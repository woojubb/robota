import type { IRecordStorage, IRecordTx } from '../../application/ports.js';
import type { IApiKey, IDayTotals, IProject, IRun, IRunRef } from '../../domain/records.js';

export type TSqlValue = string | number | null;
type TRow = Record<string, TSqlValue>;

/** The minimal synchronous SQL surface the storage needs; each host (a Durable Object, node:sqlite) adapts it. */
export interface ISqlExecutor {
  all(sql: string, ...params: TSqlValue[]): TRow[];
  run(sql: string, ...params: TSqlValue[]): void;
  /** Run `fn` atomically; a throw rolls back. */
  transaction<T>(fn: () => T): T;
}

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, body TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS keys (project_id TEXT NOT NULL, id TEXT NOT NULL, digest TEXT NOT NULL, created_at TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (project_id, id))',
  'CREATE INDEX IF NOT EXISTS keys_digest ON keys (digest)',
  'CREATE TABLE IF NOT EXISTS runs (project_id TEXT NOT NULL, id TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, lease_expires_at TEXT, body TEXT NOT NULL, PRIMARY KEY (project_id, id))',
  'CREATE INDEX IF NOT EXISTS runs_project_created ON runs (project_id, created_at)',
  'CREATE INDEX IF NOT EXISTS runs_status ON runs (status)',
  'CREATE TABLE IF NOT EXISTS usage_days (project_id TEXT NOT NULL, day TEXT NOT NULL, units INTEGER NOT NULL, runs INTEGER NOT NULL, PRIMARY KEY (project_id, day))',
];

export class SqliteStorage implements IRecordStorage {
  constructor(private readonly sql: ISqlExecutor) {
    for (const statement of SCHEMA) sql.run(statement);
  }

  transaction<T>(fn: (tx: IRecordTx) => T): T {
    return this.sql.transaction(() => fn(this.tx()));
  }

  private tx(): IRecordTx {
    const { sql } = this;
    const refs = (rows: TRow[]): IRunRef[] =>
      rows.map((row) => ({ projectId: String(row.project_id), runId: String(row.id) }));
    return {
      getProject: (id) => one<IProject>(sql.all('SELECT body FROM projects WHERE id = ?', id)),
      putProject: (project) =>
        sql.run(
          'INSERT INTO projects (id, created_at, body) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body',
          project.id,
          project.createdAt,
          JSON.stringify(project),
        ),
      listProjects: () => many<IProject>(sql.all('SELECT body FROM projects ORDER BY created_at')),

      getKey: (projectId, id) =>
        one<IApiKey>(
          sql.all('SELECT body FROM keys WHERE project_id = ? AND id = ?', projectId, id),
        ),
      putKey: (key) =>
        sql.run(
          'INSERT INTO keys (project_id, id, digest, created_at, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id, id) DO UPDATE SET body = excluded.body',
          key.projectId,
          key.id,
          key.digest,
          key.createdAt,
          JSON.stringify(key),
        ),
      findKeyByDigest: (digest) =>
        one<IApiKey>(sql.all('SELECT body FROM keys WHERE digest = ? LIMIT 1', digest)),
      listKeys: (projectId) =>
        many<IApiKey>(
          sql.all('SELECT body FROM keys WHERE project_id = ? ORDER BY created_at', projectId),
        ),

      getRun: (projectId, id) =>
        one<IRun>(sql.all('SELECT body FROM runs WHERE project_id = ? AND id = ?', projectId, id)),
      putRun: (run) =>
        sql.run(
          'INSERT INTO runs (project_id, id, status, created_at, lease_expires_at, body) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, id) DO UPDATE SET status = excluded.status, lease_expires_at = excluded.lease_expires_at, body = excluded.body',
          run.projectId,
          run.id,
          run.status,
          run.createdAt,
          run.lease?.expiresAt ?? null,
          JSON.stringify(run),
        ),
      listRuns: (projectId, limit) =>
        many<IRun>(
          sql.all(
            'SELECT body FROM runs WHERE project_id = ? ORDER BY created_at DESC LIMIT ?',
            projectId,
            limit,
          ),
        ),
      countActiveRuns: (projectId) =>
        Number(
          sql.all(
            "SELECT COUNT(*) AS n FROM runs WHERE project_id = ? AND status IN ('queued', 'running')",
            projectId,
          )[0]?.n ?? 0,
        ),
      queuedBefore: (iso, limit) =>
        refs(
          sql.all(
            "SELECT project_id, id FROM runs WHERE status = 'queued' AND created_at < ? ORDER BY created_at LIMIT ?",
            iso,
            limit,
          ),
        ),
      leaseExpiredBefore: (iso, limit) =>
        refs(
          sql.all(
            "SELECT project_id, id FROM runs WHERE status = 'running' AND lease_expires_at < ? ORDER BY created_at LIMIT ?",
            iso,
            limit,
          ),
        ),

      getDay: (projectId, day): IDayTotals => {
        const row = sql.all(
          'SELECT units, runs FROM usage_days WHERE project_id = ? AND day = ?',
          projectId,
          day,
        )[0];
        return { units: Number(row?.units ?? 0), runs: Number(row?.runs ?? 0) };
      },
      putDay: (projectId, day, totals) =>
        sql.run(
          'INSERT INTO usage_days (project_id, day, units, runs) VALUES (?, ?, ?, ?) ON CONFLICT(project_id, day) DO UPDATE SET units = excluded.units, runs = excluded.runs',
          projectId,
          day,
          totals.units,
          totals.runs,
        ),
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
