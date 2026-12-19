/**
 * What the parts of an object with a database of its own stand on: one step for each change, a number that
 * says in which order things changed, readers that wait for the next number, the day's counts, and the one
 * alarm. `TList` names the lists of which a page wants to know when they changed.
 */
import { errorKind } from '../http/frame.js';
import { dayOf, numberOf, type ISql } from '../sql.js';
import { createDayCounts, DAYS_TABLE } from './days.js';

/** A part as the object needs it; what else it brings is the service's. */
export interface IObjectPart {
  readonly name: string;
  /** One list of statements for each step of the schema. A step is never changed, only followed by another. */
  readonly tables?: readonly (readonly string[])[];
  /** The earliest moment this part has something to do. */
  wakeAt?(): number | undefined;
  /** Does what is due. It only writes; what talks to the outside is started through `beside`. */
  onWake?(now: number): void;
}

export interface IObjectChange<TList extends string> {
  /** The number of this change. */
  readonly rev: number;
  /** The list changed: pages read it again. */
  touch(list: TList): void;
}

export interface IObjectCore<TList extends string> {
  readonly sql: ISql;
  now(): number;
  newId(): string;
  /**
   * Everything inside commits together. Inside another change it belongs to that one, and is taken back
   * alone when it throws and the outer one goes on.
   */
  change<T>(work: (change: IObjectChange<TList>) => T): T;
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

/** Readers one object can have waiting; more are answered at once. */
const MAX_WAITING = 8;
const DAY_MS = 86_400_000;
const FIRST_PAUSE_MS = 2_000;
const LONGEST_PAUSE_MS = 60_000;
const DAYS_KEPT = 2;

/**
 * Each list is a column, so its name is a plain word. The table is made when an object is opened and has no
 * steps: a list that is named later is missing in the objects there are.
 */
export const coreTables = (lists: readonly string[]): readonly string[] => [
  `CREATE TABLE core (one INTEGER PRIMARY KEY CHECK (one = 1), ${['rev', ...lists].map((name) => `${name} INTEGER NOT NULL DEFAULT 0`).join(', ')})`,
  'INSERT INTO core (one) VALUES (1)',
  DAYS_TABLE,
];

export interface IObjectRuntime {
  now(): number;
  newId(): string;
  /** Keeps the object alive until the work has ended. */
  keep(work: Promise<void>): void;
  /** Sets the one alarm, or none. */
  setAlarm(at: number | null): void;
  log(event: string, detail: Record<string, unknown>): void;
}

export interface IObjectCoreHandle<TList extends string> extends IObjectCore<TList> {
  attach(parts: readonly IObjectPart[]): void;
  /** Does everything that is due and sets the next alarm. Never throws. */
  wake(): void;
  wakeAt(): number | undefined;
}

/** What a change has gathered until it is written. */
interface IOpen<TList> {
  rev: number;
  touched: Set<TList>;
  after: (() => void)[];
}

export function createObjectCore<TList extends string>(
  sql: ISql,
  lists: readonly TList[],
  runtime: IObjectRuntime,
): IObjectCoreHandle<TList> {
  let parts: readonly IObjectPart[] = [];
  let open: IOpen<TList> | undefined;
  let alarm: number | null | undefined;
  const readers = new Set<() => void>();
  /** Parts whose last turn failed: when to try again, and how long they waited. */
  const stumbled = new Map<string, { until: number; pause: number }>();

  const days = createDayCounts(sql);

  const revNow = () => numberOf(sql.all('SELECT rev FROM core')[0] ?? {}, 'rev');
  const today = (what: string) => days.of(dayOf(runtime.now()), what);

  function countToday(what: string, amount: number): void {
    const now = runtime.now();
    days.add(dayOf(now), what, amount);
    days.forget(dayOf(now - DAYS_KEPT * DAY_MS));
  }

  /** A part that fails, or is due again right after its work, is asked later and later. */
  function stumble(part: string, why: string): void {
    const before = stumbled.get(part)?.pause;
    const pause = before ? Math.min(before * 2, LONGEST_PAUSE_MS) : FIRST_PAUSE_MS;
    stumbled.set(part, { until: runtime.now() + pause, pause });
    runtime.log('stumbled', { part, why });
  }

  /** When a part must act. One that is wrong about it must not take the alarm away from the others. */
  function dueOf(part: IObjectPart): number | undefined {
    const { name } = part;
    try {
      const at = part.wakeAt?.();
      if (at === undefined) return undefined;
      if (!Number.isFinite(at)) throw new TypeError('no time');
      return Math.max(at, stumbled.get(name)?.until ?? 0);
    } catch (error) {
      const paused = stumbled.get(name);
      if (!paused || paused.until <= runtime.now()) stumble(name, errorKind(error));
      return stumbled.get(name)?.until;
    }
  }

  function wakeAt(): number | undefined {
    const times = parts.map(dueOf).filter((at) => at !== undefined);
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
  function nested<T>(outer: IOpen<TList>, work: (change: IObjectChange<TList>) => T): T {
    const mine: IOpen<TList> = { rev: outer.rev, touched: new Set(), after: [] };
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

  function change<T>(work: (change: IObjectChange<TList>) => T): T {
    if (open) return nested(open, work);
    const current: IOpen<TList> = { rev: 0, touched: new Set(), after: [] };
    let result: T;
    try {
      result = sql.transaction(() => {
        sql.run('UPDATE core SET rev = rev + 1');
        current.rev = revNow();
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
      const row = sql.all('SELECT * FROM core')[0] ?? {};
      const of = Object.fromEntries(lists.map((list) => [list, numberOf(row, list)]));
      return { ...(of as Record<TList, number>), rev: numberOf(row, 'rev') };
    },
    newer(after, waitMs) {
      if (waitMs <= 0 || revNow() > after) return Promise.resolve();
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
    attach(all) {
      parts = all;
    },
    wakeAt,
    wake() {
      const now = runtime.now();
      for (const part of parts) {
        const at = dueOf(part);
        if (at === undefined || at > now) continue;
        const { name } = part;
        try {
          part.onWake?.(now);
        } catch (error) {
          // One part that fails must not keep the others from speaking in time.
          stumble(name, errorKind(error));
          continue;
        }
        const pause = stumbled.get(name);
        stumbled.delete(name);
        const next = dueOf(part);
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
