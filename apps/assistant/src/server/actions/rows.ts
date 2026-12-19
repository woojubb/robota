/** Something that waits for the person, as one row with one state. */
import type { ISql, TRow } from '@robota-sdk/service-kit';

import type { IActionView, ILetter, TActionState } from '../../shared/contract';
import type { IManyChange } from '../person/feature';

export interface ILetterPayload {
  letter: ILetter;
  /** The person never wrote this address themselves. */
  unfamiliar: boolean;
}
/**
 * A target that is no longer as the card showed it is left alone. Only an entry's title is kept with it: the
 * words of a memory stand nowhere but in the memory, so that deleting it deletes them.
 */
export interface IManyPayload {
  what: IManyChange['what'];
  does: IManyChange['does'];
  change?: Record<string, unknown>;
  targets: { id: string; title?: string; updatedAt?: string }[];
}

interface IKept {
  id: string;
  state: TActionState;
  createdAt: number;
  expiresAt: number;
  decidedAt?: number;
  /** The call that sends it is under way. */
  sending: boolean;
  /** How often sending was begun. */
  tries: number;
  /** The letter is counted in the day's letters over everybody. */
  counted: boolean;
}
export type TAction =
  | (IKept & { kind: 'letter'; payload: ILetterPayload })
  | (IKept & { kind: 'many'; payload: IManyPayload });
export type TLetterAction = Extract<TAction, { kind: 'letter' }>;

export const ACTION_TABLES = [
  `CREATE TABLE actions (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('letter','many')),
    state TEXT NOT NULL CHECK (state IN ('waiting','declined','expired','doing','done','refused','unknown')),
    payload TEXT NOT NULL, run TEXT NOT NULL, call TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    decided_at INTEGER, act_at INTEGER, sending INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0,
    counted INTEGER NOT NULL DEFAULT 0, forgotten INTEGER NOT NULL DEFAULT 0, UNIQUE (run, call))`,
  'CREATE INDEX actions_act ON actions (act_at) WHERE act_at IS NOT NULL',
];

function actionOf(row: TRow): TAction {
  return {
    id: String(row['id']),
    kind: row['kind'],
    state: row['state'],
    payload: JSON.parse(String(row['payload'])) as unknown,
    createdAt: Number(row['created_at']),
    expiresAt: Number(row['expires_at']),
    ...(row['decided_at'] === null ? {} : { decidedAt: Number(row['decided_at']) }),
    sending: row['sending'] === 1,
    tries: Number(row['tries']),
    counted: row['counted'] === 1,
  } as TAction;
}

/** `titlesOf` names what a change of many is about. */
export function viewOf(
  action: TAction,
  titlesOf: (payload: IManyPayload) => string[],
): IActionView {
  const when = (at: number) => new Date(at).toISOString();
  return {
    id: action.id,
    kind: action.kind,
    state: action.state,
    ...(action.kind === 'letter'
      ? {
          letter: {
            ...action.payload.letter,
            ...(action.payload.unfamiliar ? { unfamiliar: true as const } : {}),
          },
        }
      : {
          many: {
            what: action.payload.what,
            does: action.payload.does,
            titles: titlesOf(action.payload),
            ...(action.payload.change ? { change: action.payload.change } : {}),
          },
        }),
    createdAt: when(action.createdAt),
    expiresAt: when(action.expiresAt),
    ...(action.decidedAt === undefined ? {} : { decidedAt: when(action.decidedAt) }),
  };
}

export function createRows(sql: ISql) {
  const find = (where: string, ...params: (string | number)[]) =>
    sql.all(`SELECT * FROM actions WHERE ${where}`, ...params).map(actionOf);
  return {
    get: (id: string): TAction | undefined => find('id = ?', id)[0],
    ofCall: (run: string, call: string): TAction | undefined =>
      find('run = ? AND call = ?', run, call)[0],
    all: () => find('1 ORDER BY created_at, rowid'),
    due: (now: number) => find('act_at <= ? ORDER BY act_at', now),
    nextAt(): number | undefined {
      const at = sql.all('SELECT MIN(act_at) AS at FROM actions')[0]?.['at'];
      return typeof at === 'number' ? at : undefined;
    },
    waiting: () =>
      Number(sql.all("SELECT COUNT(*) AS n FROM actions WHERE state = 'waiting'")[0]?.['n'] ?? 0),
    add(action: {
      id: string;
      kind: TAction['kind'];
      payload: ILetterPayload | IManyPayload;
      run: string;
      call: string | null;
      createdAt: number;
      expiresAt: number;
    }): void {
      sql.run(
        `INSERT INTO actions (id, kind, state, payload, run, call, created_at, expires_at, act_at)
          VALUES (?, ?, 'waiting', ?, ?, ?, ?, ?, ?)`,
        action.id,
        action.kind,
        JSON.stringify(action.payload),
        action.run,
        action.call,
        action.createdAt,
        action.expiresAt,
        action.expiresAt,
      );
    },
    rewrite: (id: string, payload: ILetterPayload) =>
      sql.run('UPDATE actions SET payload = ? WHERE id = ?', JSON.stringify(payload), id),
    decided: (id: string, at: number) =>
      sql.run('UPDATE actions SET decided_at = ? WHERE id = ?', at, id),
    /** Nothing is left to do about it, and what was forgotten meanwhile can go. */
    end(id: string, state: TActionState): void {
      sql.run('UPDATE actions SET state = ?, act_at = NULL, sending = 0 WHERE id = ?', state, id);
      sql.run('DELETE FROM actions WHERE id = ? AND forgotten = 1', id);
    },
    /** Sending begins; when nothing is heard of it, it counts as lost at `lostAt`. */
    sending: (id: string, lostAt: number) =>
      sql.run(
        "UPDATE actions SET state = 'doing', sending = 1, tries = tries + 1, act_at = ? WHERE id = ?",
        lostAt,
        id,
      ),
    /** It has certainly not gone out, and is sent again then. */
    putOff: (id: string, until: number) =>
      sql.run('UPDATE actions SET sending = 0, act_at = ? WHERE id = ?', until, id),
    count: (id: string) => sql.run('UPDATE actions SET counted = 1 WHERE id = ?', id),
    /** A letter being sent stays until it is known what became of it. */
    forget(id: string): void {
      sql.run('UPDATE actions SET forgotten = 1 WHERE id = ?', id);
      sql.run("DELETE FROM actions WHERE id = ? AND state != 'doing'", id);
    },
  };
}
export type TRows = ReturnType<typeof createRows>;
