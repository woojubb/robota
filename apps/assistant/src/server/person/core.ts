/**
 * What every part of a person's object stands on: one step for each change, a number that says in which
 * order things changed, readers that wait for the next number, the day's counts, and the one alarm.
 */
import type { ISql } from '@robota-sdk/service-kit';

import type { IFeature } from './feature';

export type TList = 'agenda' | 'memory' | 'profile';

export interface IChange {
  /** The number of this change. */
  readonly rev: number;
  /** The list changed: pages read it again. */
  touch(list: TList): void;
}

export interface ICore {
  readonly sql: ISql;
  now(): number;
  newId(): string;
  /** Everything inside commits together; inside another change it belongs to that one. */
  change<T>(work: (change: IChange) => T): T;
  /** Starts work that talks to the outside beside what is going on, and keeps the object for it. */
  beside(what: string, work: () => Promise<void>): void;
  revs(): { rev: number } & Record<TList, number>;
  /** Resolves when something newer than `after` is there, or after the time. */
  newer(after: number, waitMs: number): Promise<void>;
  /** Counts one more today unless that passes the limit. Days are UTC, like the platform's. */
  takeToday(what: string, limit: number, amount?: number): boolean;
  countToday(what: string, amount: number): void;
  today(what: string): number;
}

/** Readers one person's pages can have waiting; more are answered at once. */
const MAX_WAITING = 8;
const DAY_MS = 86_400_000;
const FIRST_PAUSE_MS = 2_000;
const LONGEST_PAUSE_MS = 60_000;
const DAYS_KEPT = 2;

export const CORE_TABLES = [
  'CREATE TABLE core (one INTEGER PRIMARY KEY CHECK (one = 1), rev INTEGER NOT NULL DEFAULT 0, agenda INTEGER NOT NULL DEFAULT 0, memory INTEGER NOT NULL DEFAULT 0, profile INTEGER NOT NULL DEFAULT 0)',
  'INSERT INTO core (one) VALUES (1)',
  'CREATE TABLE days (day TEXT NOT NULL, what TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, what)) WITHOUT ROWID',
];

export interface IRuntime {
  now(): number;
  newId(): string;
  /** Keeps the object alive until the work has ended. */
  keep(work: Promise<void>): void;
  /** Sets the one alarm, or none. */
  setAlarm(at: number | null): void;
  log(event: string, detail: Record<string, unknown>): void;
}

export interface ICoreHandle extends ICore {
  attach(features: readonly IFeature[]): void;
  /** Does everything that is due and sets the next alarm. Never throws. */
  wake(): void;
  wakeAt(): number | undefined;
}

export function createCore(sql: ISql, runtime: IRuntime): ICoreHandle {
  let features: readonly IFeature[] = [];
  let open: { rev: number; touched: Set<TList> } | undefined;
  let alarm: number | null | undefined;
  const readers = new Set<() => void>();
  /** Parts whose last turn failed: when to try again, and how long they waited. */
  const stumbled = new Map<string, { until: number; pause: number }>();

  const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
  const number = (row: Record<string, unknown> | undefined, key: string) => Number(row?.[key] ?? 0);

  function today(what: string): number {
    return number(
      sql.all('SELECT n FROM days WHERE day = ? AND what = ?', dayOf(runtime.now()), what)[0],
      'n',
    );
  }

  function countToday(what: string, amount: number): void {
    const day = dayOf(runtime.now());
    sql.run(
      'INSERT INTO days (day, what, n) VALUES (?, ?, ?) ON CONFLICT (day, what) DO UPDATE SET n = MAX(0, n + excluded.n)',
      day,
      what,
      amount,
    );
    sql.run('DELETE FROM days WHERE day < ?', dayOf(runtime.now() - DAYS_KEPT * DAY_MS));
  }

  function wakeAt(): number | undefined {
    let earliest: number | undefined;
    for (const feature of features) {
      const at = feature.wakeAt?.();
      if (at === undefined) continue;
      const then = Math.max(at, stumbled.get(feature.name)?.until ?? 0);
      if (earliest === undefined || then < earliest) earliest = then;
    }
    return earliest;
  }

  function settle(): void {
    const next = wakeAt() ?? null;
    if (next === alarm) return;
    alarm = next;
    runtime.setAlarm(next);
  }

  function told(): void {
    for (const reader of [...readers]) reader();
  }

  function change<T>(work: (change: IChange) => T): T {
    if (open) {
      const current = open;
      return work({ rev: current.rev, touch: (list) => void current.touched.add(list) });
    }
    try {
      const result = sql.transaction(() => {
        sql.run('UPDATE core SET rev = rev + 1');
        const current = {
          rev: number(sql.all('SELECT rev FROM core')[0], 'rev'),
          touched: new Set<TList>(),
        };
        open = current;
        const value = work({ rev: current.rev, touch: (list) => void current.touched.add(list) });
        for (const list of current.touched) sql.run(`UPDATE core SET ${list} = ?`, current.rev);
        return value;
      });
      open = undefined;
      settle();
      told();
      return result;
    } finally {
      open = undefined;
    }
  }

  return {
    sql,
    now: () => runtime.now(),
    newId: () => runtime.newId(),
    change,
    today,
    countToday,
    takeToday(what, limit, amount = 1) {
      if (today(what) + amount > limit) return false;
      countToday(what, amount);
      return true;
    },
    beside(what, work) {
      runtime.keep(
        work().catch((error: unknown) =>
          runtime.log('failed', { what, kind: error instanceof Error ? error.name : 'unknown' }),
        ),
      );
    },
    revs() {
      const row = sql.all('SELECT rev, agenda, memory, profile FROM core')[0];
      return {
        rev: number(row, 'rev'),
        agenda: number(row, 'agenda'),
        memory: number(row, 'memory'),
        profile: number(row, 'profile'),
      };
    },
    newer(after, waitMs) {
      if (waitMs <= 0 || number(sql.all('SELECT rev FROM core')[0], 'rev') > after)
        return Promise.resolve();
      if (readers.size >= MAX_WAITING) return Promise.resolve();
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          readers.delete(done);
          resolve();
        };
        const timer = setTimeout(done, waitMs);
        readers.add(done);
      });
    },
    attach(parts) {
      features = parts;
    },
    wakeAt,
    wake() {
      const now = runtime.now();
      for (const feature of features) {
        const at = feature.wakeAt?.();
        const pause = stumbled.get(feature.name);
        if (at === undefined || at > now || (pause && pause.until > now)) continue;
        try {
          feature.onWake?.(now);
          stumbled.delete(feature.name);
        } catch (error) {
          // One part that fails must not keep the others from speaking in time.
          const next = Math.min(pause ? pause.pause * 2 : FIRST_PAUSE_MS, LONGEST_PAUSE_MS);
          stumbled.set(feature.name, { until: now + next, pause: next });
          runtime.log('stumbled', {
            part: feature.name,
            kind: error instanceof Error ? error.name : 'unknown',
          });
        }
      }
      // The alarm that rang is gone, whatever was set before.
      alarm = undefined;
      settle();
    },
  };
}
