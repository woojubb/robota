/**
 * What every part of a person's object stands on: one step for each change, a number that says in which
 * order things changed, readers that wait for the next number, the day's counts, and the one alarm.
 */
import { errorKind, type ISql } from '@robota-sdk/service-kit';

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
  /**
   * Everything inside commits together. Inside another change it belongs to that one, and is taken back
   * alone when it throws and the outer one goes on.
   */
  change<T>(work: (change: IChange) => T): T;
  /**
   * Starts work that talks to the outside beside what is going on, and keeps the object for it. Inside a
   * change it starts once that is written, and never when it is taken back.
   */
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

/** What a change has gathered until it is written. */
interface IOpen {
  rev: number;
  touched: Set<TList>;
  after: (() => void)[];
}

export function createCore(sql: ISql, runtime: IRuntime): ICoreHandle {
  let features: readonly IFeature[] = [];
  let open: IOpen | undefined;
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

  /** A part that fails, or is due again right after its work, is asked later and later. */
  function stumble(part: string, why: string): void {
    const before = stumbled.get(part)?.pause;
    const pause = before ? Math.min(before * 2, LONGEST_PAUSE_MS) : FIRST_PAUSE_MS;
    stumbled.set(part, { until: runtime.now() + pause, pause });
    runtime.log('stumbled', { part, why });
  }

  /** When a part must act. One that is wrong about it must not take the alarm away from the others. */
  function dueOf(feature: IFeature): number | undefined {
    try {
      const at = feature.wakeAt?.();
      if (at === undefined) return undefined;
      if (!Number.isFinite(at)) throw new TypeError('no time');
      return Math.max(at, stumbled.get(feature.name)?.until ?? 0);
    } catch (error) {
      const paused = stumbled.get(feature.name);
      if (!paused || paused.until <= runtime.now()) stumble(feature.name, errorKind(error));
      return stumbled.get(feature.name)?.until;
    }
  }

  function wakeAt(): number | undefined {
    const times = features.map(dueOf).filter((at) => at !== undefined);
    return times.length > 0 ? Math.min(...times) : undefined;
  }

  function settle(): void {
    const next = wakeAt() ?? null;
    if (next === alarm) return;
    alarm = next;
    runtime.setAlarm(next);
  }

  function start(what: string, work: () => Promise<void>): void {
    // Through a promise, so that work that fails at once fails beside its caller too.
    const under = Promise.resolve().then(work);
    runtime.keep(
      under.catch((error: unknown) => runtime.log('failed', { what, kind: errorKind(error) })),
    );
  }

  /** A change inside another is taken back alone when it is refused and somebody catches that. */
  function within<T>(outer: IOpen, work: (change: IChange) => T): T {
    const mine: IOpen = { rev: outer.rev, touched: new Set(), after: [] };
    open = mine;
    try {
      const result = sql.transaction(() =>
        work({ rev: mine.rev, touch: (list) => void mine.touched.add(list) }),
      );
      for (const list of mine.touched) outer.touched.add(list);
      outer.after.push(...mine.after);
      return result;
    } finally {
      open = outer;
    }
  }

  function change<T>(work: (change: IChange) => T): T {
    if (open) return within(open, work);
    const current: IOpen = { rev: 0, touched: new Set(), after: [] };
    let result: T;
    try {
      result = sql.transaction(() => {
        sql.run('UPDATE core SET rev = rev + 1');
        current.rev = number(sql.all('SELECT rev FROM core')[0], 'rev');
        open = current;
        const value = work({
          rev: current.rev,
          touch: (list) => void current.touched.add(list),
        });
        for (const list of current.touched) sql.run(`UPDATE core SET ${list} = ?`, current.rev);
        return value;
      });
    } finally {
      open = undefined;
    }
    settle();
    for (const reader of [...readers]) reader();
    for (const begin of current.after) begin();
    return result;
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
      if (open) open.after.push(() => start(what, work));
      else start(what, work);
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
        const at = dueOf(feature);
        if (at === undefined || at > now) continue;
        const { name } = feature;
        try {
          feature.onWake?.(now);
        } catch (error) {
          // One part that fails must not keep the others from speaking in time.
          stumble(name, errorKind(error));
          continue;
        }
        const pause = stumbled.get(name);
        stumbled.delete(name);
        const next = dueOf(feature);
        if (next === undefined || next > runtime.now()) continue;
        if (pause) stumbled.set(name, pause);
        stumble(name, 'still due');
      }
      // The alarm that rang is gone, whatever was set before.
      alarm = undefined;
      settle();
    },
  };
}
