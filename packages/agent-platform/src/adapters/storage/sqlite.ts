import type { TSettlementRecord } from '../../domain/settlement.js';
import type { IRunEvent, IResourceEvent } from '../../contracts/index.js';
import type { IRecordStorage, IRecordTx } from '../../application/ports.js';
import {
  ACCOUNT_USAGE_END,
  RESERVATION_PREFIX,
  RESERVATION_END,
  ACCOUNT_USAGE_PREFIX,
  type IAccount,
  type IApiKey,
  type IConnection,
  type IDayTotals,
  type IProject,
  type IRun,
  type IRunRef,
  type IWebhook,
} from '../../domain/records.js';

export type TSqlValue = string | number | null;
type TRow = Record<string, TSqlValue>;

/**
 * The SQL surface the storage needs. Statements are synchronous (SQLite in a process or an edge object);
 * `transaction` makes the whole async callback one serializable unit, and a throw rolls it back.
 */
export interface ISqlExecutor {
  all(sql: string, ...params: TSqlValue[]): TRow[];
  run(sql: string, ...params: TSqlValue[]): void;
  transaction<T>(fn: () => Promise<T>): Promise<T>;
}

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, body TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS keys (project_id TEXT NOT NULL, id TEXT NOT NULL, digest TEXT NOT NULL, created_at TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (project_id, id))',
  'CREATE INDEX IF NOT EXISTS keys_digest ON keys (digest)',
  'CREATE TABLE IF NOT EXISTS runs (project_id TEXT NOT NULL, id TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, lease_expires_at TEXT, body TEXT NOT NULL, PRIMARY KEY (project_id, id))',
  'CREATE TABLE IF NOT EXISTS retired_runs (project_id TEXT NOT NULL, id TEXT NOT NULL, identity TEXT NOT NULL, PRIMARY KEY (project_id, id))',
  'CREATE INDEX IF NOT EXISTS runs_project_created ON runs (project_id, created_at)',
  'CREATE INDEX IF NOT EXISTS runs_status ON runs (status)',
  // Partial, so a run for no one costs it nothing.
  "CREATE INDEX IF NOT EXISTS runs_end_user ON runs (project_id, json_extract(body, '$.endUserId')) WHERE json_extract(body, '$.endUserId') IS NOT NULL",
  'CREATE TABLE IF NOT EXISTS usage_days (project_id TEXT NOT NULL, day TEXT NOT NULL, capability TEXT NOT NULL, units INTEGER NOT NULL, runs INTEGER NOT NULL, PRIMARY KEY (project_id, day, capability))',
  'CREATE TABLE IF NOT EXISTS run_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL)',
  "CREATE INDEX IF NOT EXISTS finished_by_project ON run_events(json_extract(body, '$.projectId'), json_extract(body, '$.at')) WHERE json_extract(body, '$.type') = 'run.finished'",
  'CREATE TABLE IF NOT EXISTS resource_events (project_id TEXT NOT NULL, id TEXT NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(project_id,id))',
  'CREATE INDEX IF NOT EXISTS resource_window ON resource_events(project_id, at)',
  'CREATE TABLE IF NOT EXISTS settlement_records (account_id TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (account_id, id))',
  'CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, body TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS connections (project_id TEXT NOT NULL, name TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (project_id, name))',
  'CREATE TABLE IF NOT EXISTS webhooks (project_id TEXT PRIMARY KEY, body TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS banned_addresses (digest TEXT PRIMARY KEY)',
];

/** Storage shape, apart from the version of serialized account and run records. */
const STORAGE_SCHEMA_VERSION = 4;

export class SqliteStorage implements IRecordStorage {
  constructor(private readonly sql: ISqlExecutor) {
    for (const statement of SCHEMA) sql.run(statement);
    const stored = sql.all("SELECT value FROM meta WHERE key = 'schema_version'")[0]?.value;
    if (stored === undefined) {
      sql.run(
        "INSERT INTO meta (key, value) VALUES ('schema_version', ?)",
        String(STORAGE_SCHEMA_VERSION),
      );
    } else if (Number(stored) > STORAGE_SCHEMA_VERSION) {
      throw new Error(
        `This store was written by a newer version (schema ${stored}); refusing to open it`,
      );
    } else if (Number(stored) < STORAGE_SCHEMA_VERSION) {
      sql.run(
        "UPDATE meta SET value = ? WHERE key = 'schema_version'",
        String(STORAGE_SCHEMA_VERSION),
      );
    }
  }

  transaction<T>(fn: (tx: IRecordTx) => Promise<T>): Promise<T> {
    return this.sql.transaction(() => fn(this.tx()));
  }

  private tx(): IRecordTx {
    const { sql } = this;
    const refs = (rows: TRow[]): IRunRef[] =>
      rows.map((row) => ({
        projectId: String(row.project_id),
        runId: String(row.id),
        ...(row.reserved ? { reserved: true as const } : {}),
      }));
    return {
      getProject: async (id) =>
        one<IProject>(sql.all('SELECT body FROM projects WHERE id = ?', id)),
      putProject: async (project) =>
        sql.run(
          'INSERT INTO projects (id, created_at, body) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body',
          project.id,
          project.createdAt,
          JSON.stringify(project),
        ),
      listProjects: async () =>
        many<IProject>(sql.all('SELECT body FROM projects ORDER BY created_at')),
      listProjectsByOwner: async (ownerId) =>
        many<IProject>(
          sql.all(
            "SELECT body FROM projects WHERE json_extract(body, '$.ownerId') = ? ORDER BY created_at",
            ownerId,
          ),
        ),
      getAccount: async (id) =>
        one<IAccount>(sql.all('SELECT body FROM accounts WHERE id = ?', id)),
      findAccountByEmail: async (email) =>
        one<IAccount>(sql.all('SELECT body FROM accounts WHERE email = ?', email)),
      putAccount: async (account) =>
        sql.run(
          'INSERT INTO accounts (id, email, created_at, body) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET email = excluded.email, body = excluded.body',
          account.id,
          account.email,
          account.createdAt,
          JSON.stringify(account),
        ),
      listAccounts: async () =>
        many<IAccount>(sql.all('SELECT body FROM accounts ORDER BY created_at')),
      getSettlement: async (id, at) =>
        one<TSettlementRecord>(
          sql.all('SELECT body FROM settlement_records WHERE account_id = ? AND id = ?', id, at),
        ),
      putSettlement: async (id, at, value) =>
        sql.run(
          'INSERT INTO settlement_records (account_id, id, body) VALUES (?, ?, ?) ON CONFLICT(account_id, id) DO UPDATE SET body = excluded.body',
          id,
          at,
          JSON.stringify(value),
        ),
      deleteAccount: async (id) => {
        sql.run('DELETE FROM settlement_records WHERE account_id = ?', id);
        sql.run('DELETE FROM accounts WHERE id = ?', id);
      },
      // The body holds the live status and creation time: a repeated sign-up renews it there.
      listUnconfirmedBefore: async (iso, limit) =>
        many<IAccount>(
          sql.all(
            "SELECT body FROM accounts WHERE json_extract(body, '$.status') = 'unconfirmed' AND json_extract(body, '$.createdAt') < ? ORDER BY json_extract(body, '$.createdAt') LIMIT ?",
            iso,
            limit,
          ),
        ),
      isBannedAddress: async (digest) =>
        sql.all('SELECT 1 AS n FROM banned_addresses WHERE digest = ?', digest).length > 0,
      setBannedAddress: async (digest, on) =>
        sql.run(
          on
            ? 'INSERT INTO banned_addresses (digest) VALUES (?) ON CONFLICT(digest) DO NOTHING'
            : 'DELETE FROM banned_addresses WHERE digest = ?',
          digest,
        ),
      listBannedAddresses: async () =>
        sql.all('SELECT digest FROM banned_addresses').map((row) => String(row.digest)),
      hasBlockingRun: async (projectId) =>
        sql.all(
          `SELECT 1 AS n FROM runs WHERE project_id = ?
          AND (status = 'running' OR (status IN ('queued', 'requires_action')
            AND json_extract(body, '$.reserved') = 1)) LIMIT 1`,
          projectId,
        ).length > 0,
      deleteProject: async (id) => {
        for (const table of [
          'keys',
          'connections',
          'runs',
          'retired_runs',
          'usage_days',
          'resource_events',
          'webhooks',
        ])
          sql.run(`DELETE FROM ${table} WHERE project_id = ?`, id);
        sql.run('DELETE FROM projects WHERE id = ?', id);
      },
      getKey: async (projectId, id) =>
        one<IApiKey>(
          sql.all('SELECT body FROM keys WHERE project_id = ? AND id = ?', projectId, id),
        ),
      putKey: async (key) =>
        sql.run(
          'INSERT INTO keys (project_id, id, digest, created_at, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id, id) DO UPDATE SET body = excluded.body',
          key.projectId,
          key.id,
          key.digest,
          key.createdAt,
          JSON.stringify(key),
        ),
      findKeyByDigest: async (digest) =>
        one<IApiKey>(sql.all('SELECT body FROM keys WHERE digest = ? LIMIT 1', digest)),
      listKeys: async (projectId) =>
        many<IApiKey>(
          sql.all('SELECT body FROM keys WHERE project_id = ? ORDER BY created_at', projectId),
        ),

      getConnection: async (projectId, name) =>
        one<IConnection>(
          sql.all(
            'SELECT body FROM connections WHERE project_id = ? AND name = ?',
            projectId,
            name,
          ),
        ),
      putConnection: async (connection) =>
        sql.run(
          'INSERT INTO connections (project_id, name, body) VALUES (?, ?, ?) ON CONFLICT(project_id, name) DO UPDATE SET body = excluded.body',
          connection.projectId,
          connection.name,
          JSON.stringify(connection),
        ),
      deleteConnection: async (projectId, name) =>
        sql.run('DELETE FROM connections WHERE project_id = ? AND name = ?', projectId, name),
      listConnections: async (projectId) =>
        many<IConnection>(
          sql.all('SELECT body FROM connections WHERE project_id = ? ORDER BY name', projectId),
        ),
      ownedConnectionBytes: async (ownerId) =>
        Number(
          sql.all(
            "SELECT COALESCE(SUM(LENGTH(CAST(body AS BLOB))), 0) AS n FROM connections WHERE project_id IN (SELECT id FROM projects WHERE json_extract(body, '$.ownerId') = ?)",
            ownerId,
          )[0]?.n ?? 0,
        ),
      getRun: async (projectId, id) =>
        one<IRun>(sql.all('SELECT body FROM runs WHERE project_id = ? AND id = ?', projectId, id)),
      getRetiredRun: async (projectId, id) =>
        sql
          .all(
            'SELECT identity FROM retired_runs WHERE project_id = ? AND id = ?',
            projectId,
            id,
          )[0]
          ?.identity?.toString(),
      countRetiredRuns: async (projectId) =>
        Number(
          (projectId === undefined
            ? sql.all('SELECT COUNT(*) AS n FROM retired_runs')
            : sql.all('SELECT COUNT(*) AS n FROM retired_runs WHERE project_id = ?', projectId))[0]
            ?.n ?? 0,
        ),
      putRetiredRun: async (projectId, id, identity) =>
        sql.run(
          'INSERT INTO retired_runs (project_id, id, identity) VALUES (?, ?, ?)',
          projectId,
          id,
          identity,
        ),
      putRun: async (run) =>
        sql.run(
          'INSERT INTO runs (project_id, id, status, created_at, lease_expires_at, body) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, id) DO UPDATE SET status = excluded.status, lease_expires_at = excluded.lease_expires_at, body = excluded.body',
          run.projectId,
          run.id,
          run.status,
          run.createdAt,
          // One deadline column serves both clocks: a running run's lease, a waiting run's action.
          run.lease?.expiresAt ?? run.action?.expiresAt ?? null,
          JSON.stringify(run),
        ),
      listRuns: async (projectId, { limit, before }) =>
        many<IRun>(
          before === undefined
            ? sql.all(
                'SELECT body FROM runs WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
                projectId,
                limit,
              )
            : sql.all(
                'SELECT body FROM runs WHERE project_id = ? AND (created_at < ? OR (created_at = ? AND id < ?)) ORDER BY created_at DESC, id DESC LIMIT ?',
                projectId,
                before.createdAt,
                before.createdAt,
                before.id,
                limit,
              ),
        ),
      countActiveRuns: async (projectId) =>
        Number(
          sql.all(
            "SELECT COUNT(*) AS n FROM runs WHERE project_id = ? AND status IN ('queued', 'running')",
            projectId,
          )[0]?.n ?? 0,
        ),
      countAllActiveRuns: async (reserved) =>
        Number(
          sql.all(
            "SELECT COUNT(*) AS n FROM runs WHERE status IN ('queued', 'running') AND (? IS NULL OR COALESCE(json_extract(body, '$.reserved'), 0) = ?)",
            reserved === undefined ? null : Number(reserved),
            Number(!!reserved),
          )[0]?.n ?? 0,
        ),
      activeReservations: async (ownerId) =>
        sql
          .all(
            `SELECT r.project_id, json_extract(r.body, '$.capability') AS capability,
           CASE WHEN r.status = 'running' THEN json_extract(r.body, '$.reservedAllowance') END AS held
           FROM runs r JOIN projects p ON r.project_id = p.id
           WHERE r.status IN ('queued','running') AND json_extract(r.body, '$.reserved') = 1
           AND json_extract(p.body, '$.ownerId') = ?`,
            ownerId,
          )
          .map((row) => ({
            projectId: String(row.project_id),
            capability: String(row.capability),
            held: Number(row.held ?? 0),
          })),
      sumOwnedDay: async (day, capability) =>
        Number(
          sql.all(
            'SELECT COALESCE(SUM(units), 0) AS n FROM usage_days WHERE project_id >= ? AND project_id < ? AND day = ? AND capability = ?',
            ACCOUNT_USAGE_PREFIX,
            ACCOUNT_USAGE_END,
            day,
            capability,
          )[0]?.n ?? 0,
        ),
      countOwnedRuns: async (day) =>
        Number(
          sql.all(
            'SELECT COALESCE(SUM(runs), 0) AS n FROM usage_days WHERE project_id >= ? AND project_id < ? AND day = ?',
            ACCOUNT_USAGE_PREFIX,
            ACCOUNT_USAGE_END,
            day,
          )[0]?.n ?? 0,
        ),
      dropOwnedDaysBefore: async (day) =>
        sql.run(
          'DELETE FROM usage_days WHERE ((project_id >= ? AND project_id < ?) OR (project_id >= ? AND project_id < ?)) AND day < ?',
          ACCOUNT_USAGE_PREFIX,
          ACCOUNT_USAGE_END,
          RESERVATION_PREFIX,
          RESERVATION_END,
          day,
        ),
      // A run finishes after it is created, so `created_at` bounds the scan and the body decides.
      finishedBefore: async (iso, limit) =>
        refs(
          sql.all(
            "SELECT project_id, id FROM runs WHERE created_at < ? AND status IN ('succeeded', 'failed', 'cancelled') AND json_extract(body, '$.finishedAt') < ? ORDER BY json_extract(body, '$.finishedAt') LIMIT ?",
            iso,
            iso,
            limit,
          ),
        ),
      endUserRuns: async (projectId, endUserId, limit) =>
        refs(
          sql.all(
            "SELECT project_id, id FROM runs WHERE project_id = ? AND json_extract(body, '$.endUserId') = ? LIMIT ?",
            projectId,
            endUserId,
            limit,
          ),
        ),
      deleteRun: async (projectId, runId) =>
        sql.run('DELETE FROM runs WHERE project_id = ? AND id = ?', projectId, runId),
      queuedBefore: async (iso, limit) =>
        refs(
          sql.all(
            // A run the previous version queued during a deploy has no `queuedAt` yet; its creation stands in.
            "SELECT project_id, id, json_extract(body, '$.reserved') AS reserved FROM runs WHERE status = 'queued' AND COALESCE(json_extract(body, '$.queuedAt'), created_at) < ? ORDER BY created_at LIMIT ?",
            iso,
            limit,
          ),
        ),
      leaseExpiredBefore: async (iso, limit) =>
        refs(
          sql.all(
            "SELECT project_id, id FROM runs WHERE status = 'running' AND lease_expires_at < ? ORDER BY created_at LIMIT ?",
            iso,
            limit,
          ),
        ),
      actionExpiredBefore: async (iso, limit) =>
        refs(
          sql.all(
            "SELECT project_id, id FROM runs WHERE status = 'requires_action' AND lease_expires_at < ? ORDER BY created_at LIMIT ?",
            iso,
            limit,
          ),
        ),
      getDay: async (projectId, day, capability): Promise<IDayTotals> => {
        const row = sql.all(
          'SELECT units, runs FROM usage_days WHERE project_id = ? AND day = ? AND capability = ?',
          projectId,
          day,
          capability,
        )[0];
        return { units: Number(row?.units ?? 0), runs: Number(row?.runs ?? 0) };
      },
      putDay: async (projectId, day, capability, totals) =>
        sql.run(
          'INSERT INTO usage_days (project_id, day, capability, units, runs) VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id, day, capability) DO UPDATE SET units = excluded.units, runs = excluded.runs',
          projectId,
          day,
          capability,
          totals.units,
          totals.runs,
        ),
      listDay: async (projectId, day) =>
        Object.fromEntries(
          sql
            .all(
              'SELECT capability, units, runs FROM usage_days WHERE project_id = ? AND day = ?',
              projectId,
              day,
            )
            .map((row) => [
              String(row.capability),
              { units: Number(row.units), runs: Number(row.runs) },
            ]),
        ),
      getResource: async (projectId, id) =>
        one<IResourceEvent>(
          sql.all('SELECT body FROM resource_events WHERE project_id=? AND id=?', projectId, id),
        ),
      putResource: async (projectId, event) =>
        sql.run(
          'INSERT INTO resource_events(project_id,id,at,body) VALUES (?,?,?,?)',
          projectId,
          event.id,
          event.at,
          JSON.stringify(event),
        ),
      visitResources: async (projectId, from, through, visit) => {
        // Keyset pages keep a year of activity out of memory. Break ties by the row's immutable id.
        for (const source of [
          {
            table: 'run_events',
            scope:
              "json_extract(body, '$.type') = 'run.finished' AND json_extract(body, '$.projectId')",
            time: "json_extract(body, '$.at')",
          },
          { table: 'resource_events', scope: 'project_id', time: 'at' },
        ]) {
          let at = from;
          let last = 0;
          const pageSize = 128;
          for (;;) {
            const rows = sql.all(
              `SELECT rowid AS cursor, body FROM ${source.table} WHERE ${source.scope} = ?
               AND ${source.time} BETWEEN ? AND ? AND (${source.time},rowid) > (?,?)
               ORDER BY ${source.time},rowid LIMIT ?`,
              projectId,
              at,
              through,
              at,
              last,
              pageSize,
            );
            for (const row of rows) {
              last = Number(row.cursor);
              const event = JSON.parse(String(row.body)) as IResourceEvent | IRunEvent;
              at = event.at;
              visit('type' in event ? { ...event, seq: last } : event);
            }
            if (rows.length < pageSize) break;
          }
        }
      },
      appendEvent: async (event) =>
        sql.run('INSERT INTO run_events (body) VALUES (?)', JSON.stringify(event)),
      readEvents: async (after, limit) =>
        sql
          .all('SELECT seq, body FROM run_events WHERE seq > ? ORDER BY seq LIMIT ?', after, limit)
          .map((row) => ({
            ...(JSON.parse(String(row.body)) as Omit<IRunEvent, 'seq'>),
            seq: Number(row.seq),
          })),
      getWebhook: async (projectId) =>
        one<IWebhook>(sql.all('SELECT body FROM webhooks WHERE project_id = ?', projectId)),
      putWebhook: async (webhook) =>
        sql.run(
          'INSERT INTO webhooks (project_id, body) VALUES (?, ?) ON CONFLICT(project_id) DO UPDATE SET body = excluded.body',
          webhook.projectId,
          JSON.stringify(webhook),
        ),
      deleteWebhook: async (projectId) =>
        sql.run('DELETE FROM webhooks WHERE project_id = ?', projectId),
      listWebhooks: async () =>
        many<IWebhook>(sql.all('SELECT body FROM webhooks ORDER BY project_id')),
      // A webhook's cursor follows the end of the log, so filtering the rows after it by project is enough.
      readProjectEvents: async (projectId, after, limit) =>
        sql
          .all(
            "SELECT seq, body FROM run_events WHERE seq > ? AND json_extract(body, '$.projectId') = ? ORDER BY seq LIMIT ?",
            after,
            projectId,
            limit,
          )
          .map((row) => ({
            ...(JSON.parse(String(row.body)) as Omit<IRunEvent, 'seq'>),
            seq: Number(row.seq),
          })),
      lastEventSeq: async () =>
        Number(sql.all('SELECT MAX(seq) AS seq FROM run_events')[0]?.seq ?? 0),
    };
  }
}

function one<T>(rows: TRow[]): T | undefined {
  const body = rows[0]?.body;
  return typeof body === 'string' ? (JSON.parse(body) as T) : undefined;
}
function many<T>(rows: TRow[]): T[] {
  return rows.map((row) => JSON.parse(String(row.body)) as T);
}
