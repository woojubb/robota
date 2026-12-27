/** The rows of turns and of the tool calls they carried out. Every change happens inside `core.change`. */
import type { IAgentToolDecision, IWebSource } from '@robota-sdk/agent-platform-robota/contract';
import { numberOf, textOf, type ISql, type TRow, type TSqlValue } from '@robota-sdk/service-kit';

import type { TDoing, TErrorCode } from '../../shared/contract';
import type { ICarriedOut, IOwnWork } from '../person/ports';

export type TLane = 'asked' | 'own';
/** `new`: nothing is composed. `ready`: the exact request is kept, it may have arrived. `sent`: it has. */
export type TTurnState = 'new' | 'ready' | 'sent' | 'done' | 'failed' | 'stopped';

/** What a run answered, as the page would show it. */
export interface ISaid {
  text: string;
  used: string[];
  sources: IWebSource[];
  cut?: true;
}

export interface ITurn {
  id: string;
  lane: TLane;
  state: TTurnState;
  run: string;
  /** The body of the request, as it was and will be sent. */
  request: string;
  refs: string;
  work?: IOwnWork;
  /**
   * What its first run answered, saying that it did something it had not done. The turn has its second and
   * last run then, and falls back to this. `memoryRev`: the change number of the memories when it was said.
   */
  undone?: ISaid & { memoryRev: number };
  composedAt: number;
  /** The change number of the memories when it was composed. */
  memoryRev: number;
  doing?: TDoing;
  query?: string;
  /** Why it waits, or why it failed. */
  reason?: TErrorCode;
  tries: number;
  tryAt: number;
  giveUpAt: number;
}

/** What the calls of a run made or changed. */
export interface IMade {
  /** Something is not as it was, whether or not there is a card to show it. */
  changed: boolean;
  /** A call that would have changed something was refused. */
  refused: boolean;
  entries: string[];
  memories: string[];
  actions: string[];
  /** An approved remote call may have happened even when its final result was lost. */
  external?: boolean;
  /** Kept only on the call row to reconstruct an MCP decision after a lost answer. */
  approved?: boolean;
}

type TKeptResult =
  | (ICarriedOut & Pick<IMade, 'changed' | 'refused'> & { external?: boolean })
  | (IAgentToolDecision & Pick<IMade, 'changed' | 'refused' | 'entries' | 'memories' | 'actions' | 'external'>);

const OPEN = "state IN ('new', 'ready', 'sent')";
const KEPT_MS = 30 * 86_400_000;

export const TURN_TABLES = [
  [
    `CREATE TABLE turns (id TEXT PRIMARY KEY, lane TEXT NOT NULL CHECK (lane IN ('asked', 'own')),
      state TEXT NOT NULL CHECK (state IN ('new', 'ready', 'sent', 'done', 'failed', 'stopped')),
      run TEXT NOT NULL UNIQUE, request TEXT, refs TEXT NOT NULL DEFAULT '{}', occurrence TEXT UNIQUE, work TEXT, undone TEXT,
      searches INTEGER NOT NULL DEFAULT 0, composed_at INTEGER NOT NULL DEFAULT 0,
      memory_rev INTEGER NOT NULL DEFAULT 0, doing TEXT, query TEXT, reason TEXT,
      tries INTEGER NOT NULL DEFAULT 0, try_at INTEGER, give_up_at INTEGER NOT NULL, ended_at INTEGER)`,
    `CREATE UNIQUE INDEX turns_open ON turns (lane) WHERE ${OPEN}`,
    `CREATE TABLE calls (run TEXT NOT NULL, action TEXT NOT NULL, n INTEGER NOT NULL, call TEXT NOT NULL,
      output TEXT NOT NULL, error INTEGER NOT NULL, made TEXT NOT NULL, PRIMARY KEY (run, action, n))`,
    `CREATE TABLE drops (run TEXT PRIMARY KEY, step TEXT NOT NULL CHECK (step IN ('stop', 'settle', 'delete')),
      units INTEGER, searches INTEGER, tries INTEGER NOT NULL DEFAULT 0, try_at INTEGER NOT NULL) WITHOUT ROWID`,
  ],
] as const;

type TColumn =
  | 'state'
  | 'run'
  | 'request'
  | 'refs'
  | 'undone'
  | 'searches'
  | 'composed_at'
  | 'memory_rev'
  | 'doing'
  | 'query'
  | 'reason'
  | 'tries'
  | 'try_at'
  | 'give_up_at';

function turnOf(row: TRow): ITurn {
  const has = (key: string) => row[key] !== null;
  return {
    id: textOf(row, 'id'),
    lane: row['lane'] as TLane,
    state: row['state'] as TTurnState,
    run: textOf(row, 'run'),
    request: textOf(row, 'request'),
    refs: textOf(row, 'refs'),
    ...(has('work') ? { work: JSON.parse(textOf(row, 'work')) as IOwnWork } : {}),
    ...(has('undone') ? { undone: JSON.parse(textOf(row, 'undone')) as ITurn['undone'] } : {}),
    composedAt: numberOf(row, 'composed_at'),
    memoryRev: numberOf(row, 'memory_rev'),
    ...(has('doing') ? { doing: row['doing'] as TDoing } : {}),
    ...(has('query') ? { query: textOf(row, 'query') } : {}),
    ...(has('reason') ? { reason: row['reason'] as TErrorCode } : {}),
    tries: numberOf(row, 'tries'),
    tryAt: numberOf(row, 'try_at'),
    giveUpAt: numberOf(row, 'give_up_at'),
  };
}

export type TStore = ReturnType<typeof createStore>;

export function createStore(sql: ISql) {
  const one = (where: string, ...params: TSqlValue[]): ITurn | undefined =>
    sql.all(`SELECT * FROM turns WHERE ${where}`, ...params).map(turnOf)[0];

  const forgetCalls = (run: string): void => {
    sql.run('DELETE FROM calls WHERE run = ?', run);
    sql.run('DELETE FROM connection_attempts WHERE run = ?', run);
  };

  return {
    open: (lane: TLane) => one(`lane = ? AND ${OPEN}`, lane),
    byId: (id: string) => one('id = ?', id),
    lastAsked: () => one("lane = 'asked' ORDER BY rowid DESC LIMIT 1"),
    ofOccurrence: (occurrence: string) => one('occurrence = ?', occurrence),
    /** Nobody stopped it or took it further since it was read. */
    still: (turn: ITurn) => one('id = ? AND state = ? AND run = ?', turn.id, turn.state, turn.run),

    insert(turn: Pick<ITurn, 'id' | 'lane' | 'run' | 'tryAt' | 'giveUpAt' | 'work'>): void {
      sql.run(
        `INSERT INTO turns (id, lane, state, run, occurrence, work, try_at, give_up_at)
         VALUES (?, ?, 'new', ?, ?, ?, ?, ?)`,
        turn.id,
        turn.lane,
        turn.run,
        turn.work?.occurrence ?? null,
        turn.work ? JSON.stringify(turn.work) : null,
        turn.tryAt,
        turn.giveUpAt,
      );
    },

    set(id: string, change: Partial<Record<TColumn, TSqlValue>>): void {
      const columns = Object.keys(change) as TColumn[];
      sql.run(
        `UPDATE turns SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`,
        ...columns.map((column) => change[column] ?? null),
        id,
      );
    },

    /** Keeps the submitted body only when cleanup still needs to prove which request owns the run. */
    end(
      turn: ITurn,
      state: 'done' | 'failed' | 'stopped',
      now: number,
      reason?: TErrorCode,
      retainRequest = false,
    ): void {
      sql.run(
        `UPDATE turns SET state = ?, reason = ?, ended_at = ?, request = ?, refs = '{}', work = NULL, undone = NULL,
         doing = NULL, query = NULL, try_at = NULL WHERE id = ?`,
        state,
        reason ?? null,
        now,
        retainRequest ? turn.request : null,
        turn.id,
      );
      forgetCalls(turn.run);
      sql.run(
        'DELETE FROM turns WHERE ended_at < ? AND NOT EXISTS (SELECT 1 FROM drops WHERE drops.run = turns.run)',
        now - KEPT_MS,
      );
    },

    forgetCalls,

    /** Searches that the open turn of the other lane may still make. */
    searchesHeldBeside: (lane: TLane): number =>
      numberOf(
        sql.all(
          `SELECT COALESCE(SUM(searches), 0) AS n FROM turns WHERE lane != ? AND ${OPEN}`,
          lane,
        )[0] ?? {},
        'n',
      ),

    /** The results of one reply's calls; `undefined` when they were not carried out. */
    results(
      run: string,
      action: string,
    ): ({ toolCallId: string; output: string; isError?: true } | IAgentToolDecision)[] | undefined {
      const rows = sql.all(
        'SELECT * FROM calls WHERE run = ? AND action = ? ORDER BY n',
        run,
        action,
      );
      if (rows.length === 0) return undefined;
      if (rows[0]?.['n'] === -1) return [];
      return rows.map((row) => {
        const made = JSON.parse(textOf(row, 'made')) as IMade;
        if (made.approved !== undefined)
          return { toolCallId: textOf(row, 'call'), approve: made.approved };
        return {
          toolCallId: textOf(row, 'call'),
          output: textOf(row, 'output'),
          ...(row['error'] === 1 ? { isError: true as const } : {}),
        };
      });
    },

    keepResults(
      run: string,
      action: string,
      results: readonly TKeptResult[],
    ): void {
      // An empty action still needs a receipt: a lost answer must find that it was handled.
      if (results.length === 0)
        sql.run(
          'INSERT INTO calls (run, action, n, call, output, error, made) VALUES (?, ?, ?, ?, ?, ?, ?)',
          run,
          action,
          -1,
          '',
          '',
          0,
          JSON.stringify({
            changed: false,
            refused: false,
            entries: [],
            memories: [],
            actions: [],
          } satisfies IMade),
        );
      results.forEach((result, n) => {
        const { toolCallId, ...rest } = result;
        const decision = 'approve' in rest;
        const output = decision ? '' : rest.output;
        const isError = decision ? false : rest.isError;
        const made: IMade = decision
          ? {
              changed: false,
              refused: !rest.approve,
              entries: [],
              memories: [],
              actions: [],
              external: rest.approve,
              approved: rest.approve,
            }
          : {
              changed: rest.changed,
              refused: rest.refused,
              entries: rest.entries,
              memories: rest.memories,
              actions: rest.actions,
              ...(rest.external ? { external: true } : {}),
            };
        sql.run(
          'INSERT INTO calls (run, action, n, call, output, error, made) VALUES (?, ?, ?, ?, ?, ?, ?)',
          run,
          action,
          n,
          toolCallId,
          output,
          isError ? 1 : 0,
          JSON.stringify(made satisfies IMade),
        );
      });
    },

    made(run: string): IMade {
      const all = sql
        .all('SELECT made FROM calls WHERE run = ? ORDER BY rowid', run)
        .map((row) => JSON.parse(textOf(row, 'made')) as IMade);
      const every = (key: 'entries' | 'memories' | 'actions') => [
        ...new Set(all.flatMap((made) => made[key])),
      ];
      return {
        changed: all.some(({ changed }) => changed),
        refused: all.some(({ refused }) => refused),
        entries: every('entries'),
        memories: every('memories'),
        actions: every('actions'),
        external: all.some(({ external }) => external === true) ||
          sql.all('SELECT 1 FROM connection_attempts WHERE run = ? LIMIT 1', run).length > 0,
      };
    },

    nextTry(): number | undefined {
      const at = sql.all(`SELECT MIN(try_at) AS at FROM turns WHERE ${OPEN}`)[0]?.['at'];
      return typeof at === 'number' ? at : undefined;
    },
  };
}
