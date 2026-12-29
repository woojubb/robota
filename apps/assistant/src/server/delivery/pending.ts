/** What was told and has not reached the person for certain: one row for each item, gone once it has. */
import type { ISql, TRow } from '@robota-sdk/service-kit';

import type { TUrgency } from '../person/ports';

/**
 * `push`: to be pushed at `actAt`. `pushing`: that is under way, and lost at `actAt`. `seen`: a push service
 * has it; mailed at `actAt` unless somebody reports it as shown. `mail` and `mailing`: the same as the first
 * two, by mail.
 */
export type TStep = 'push' | 'pushing' | 'seen' | 'mail' | 'mailing';

export interface IPending {
  pos: number;
  urgency: TUrgency;
  step: TStep;
  actAt: number;
  /** The time the person set, or when it was told. */
  setAt: number;
  toldAt: number;
  /** How often this step was begun. */
  tries: number;
  /** How many mails have an unknown fate. */
  doubts: number;
  /** The mail is counted in the day's limits. */
  counted: boolean;
  /** The page acknowledged this item while a mail was already under way. */
  shown: boolean;
}

export const PENDING_TABLES = [
  `CREATE TABLE deliveries (pos INTEGER PRIMARY KEY, urgency TEXT NOT NULL CHECK (urgency IN ('set','own')),
    step TEXT NOT NULL CHECK (step IN ('push','pushing','seen','mail','mailing')), act_at INTEGER NOT NULL,
    set_at INTEGER NOT NULL, told_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0,
    doubts INTEGER NOT NULL DEFAULT 0, counted INTEGER NOT NULL DEFAULT 0, under INTEGER)`,
  'CREATE INDEX deliveries_act ON deliveries (act_at)',
];

const pendingOf = (row: TRow): IPending => ({
  pos: Number(row['pos']),
  urgency: row['urgency'] as TUrgency,
  step: row['step'] as TStep,
  actAt: Number(row['act_at']),
  setAt: Number(row['set_at']),
  toldAt: Number(row['told_at']),
  tries: Number(row['tries']),
  doubts: Number(row['doubts']),
  counted: row['counted'] === 1,
  shown: row['shown'] === 1,
});

export function createPending(sql: ISql) {
  return {
    add(item: Pick<IPending, 'pos' | 'urgency' | 'actAt' | 'setAt' | 'toldAt'>): void {
      sql.run(
        "INSERT OR IGNORE INTO deliveries (pos, urgency, step, act_at, set_at, told_at) VALUES (?, ?, 'push', ?, ?, ?)",
        item.pos,
        item.urgency,
        item.actAt,
        item.setAt,
        item.toldAt,
      );
    },
    nextAt(): number | undefined {
      const at = sql.all('SELECT MIN(act_at) AS at FROM deliveries')[0]?.['at'];
      return typeof at === 'number' ? at : undefined;
    },
    due: (now: number) =>
      sql.all('SELECT * FROM deliveries WHERE act_at <= ? ORDER BY pos', now).map(pendingOf),
    at: (pos: number): IPending | undefined =>
      sql.all('SELECT * FROM deliveries WHERE pos = ?', pos).map(pendingOf)[0],
    /** Those the notification about `pos` speaks for and that still wait for what came of it. */
    pushed: (pos: number) =>
      sql
        .all("SELECT * FROM deliveries WHERE under = ? AND step = 'pushing' ORDER BY pos", pos)
        .map(pendingOf),
    go(pos: number, step: TStep, actAt: number, tries: number): void {
      sql.run(
        'UPDATE deliveries SET step = ?, act_at = ?, tries = ? WHERE pos = ?',
        step,
        actAt,
        tries,
        pos,
      );
    },
    /** `under`: the item the notification names. */
    pushing(pos: number, under: number, lostAt: number, tries: number): void {
      sql.run(
        "UPDATE deliveries SET step = 'pushing', under = ?, act_at = ?, tries = ? WHERE pos = ?",
        under,
        lostAt,
        tries,
        pos,
      );
    },
    doubt: (pos: number) => sql.run('UPDATE deliveries SET doubts = doubts + 1 WHERE pos = ?', pos),
    count: (pos: number) => sql.run('UPDATE deliveries SET counted = 1 WHERE pos = ?', pos),
    done: (pos: number) => sql.run('DELETE FROM deliveries WHERE pos = ?', pos),
    shown: (pos: number) => {
      sql.run("UPDATE deliveries SET shown = 1 WHERE pos = ? AND step = 'mailing'", pos);
      sql.run(
        "DELETE FROM deliveries WHERE (pos = ? OR under = ?) AND step <> 'mailing'",
        pos,
        pos,
      );
    },
    /** What the assistant said by itself and no notification has gone out for. */
    ownWaiting: () =>
      sql.all("SELECT 1 FROM deliveries WHERE urgency = 'own' AND step = 'push'").length > 0,
    ownSeen: () => sql.run("DELETE FROM deliveries WHERE urgency = 'own' AND step = 'push'"),
  };
}
export type TPending = ReturnType<typeof createPending>;
