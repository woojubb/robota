import type {
  IAdmission,
  IKeyRecord,
  IProjectRecord,
  IRunRecord,
  IRunRef,
  ISettlement,
  IUsageTotals,
  TAdmitOutcome,
} from '../platform/records.js';
import type { IPlatformStore } from '../platform/store.js';

export type TSqlValue = string | number | null;
type TRow = Record<string, TSqlValue>;

/** The minimal synchronous SQL surface the store needs; each host (a Durable Object, node:sqlite) adapts it. */
export interface ISqlExecutor {
  all(sql: string, ...params: TSqlValue[]): TRow[];
  run(sql: string, ...params: TSqlValue[]): void;
  /** Run `fn` as one atomic unit. */
  transaction<T>(fn: () => T): T;
}

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, body TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS keys (project_id TEXT NOT NULL, id TEXT NOT NULL, digest TEXT NOT NULL, created_at TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (project_id, id))',
  'CREATE INDEX IF NOT EXISTS keys_digest ON keys (digest)',
  'CREATE TABLE IF NOT EXISTS runs (project_id TEXT NOT NULL, id TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, lease_expires_at TEXT, body TEXT NOT NULL, PRIMARY KEY (project_id, id))',
  'CREATE INDEX IF NOT EXISTS runs_project_created ON runs (project_id, created_at)',
  'CREATE INDEX IF NOT EXISTS runs_status ON runs (status)',
  'CREATE TABLE IF NOT EXISTS usage_days (project_id TEXT NOT NULL, day TEXT NOT NULL, prompt_tokens INTEGER NOT NULL, completion_tokens INTEGER NOT NULL, runs INTEGER NOT NULL, PRIMARY KEY (project_id, day))',
];

/**
 * The durable adapter. Each port method that must be atomic runs inside one `transaction`, and a
 * Durable Object additionally serializes callers, so admission and settlement cannot interleave.
 */
export class SqliteStore implements IPlatformStore {
  constructor(private readonly sql: ISqlExecutor) {
    for (const statement of SCHEMA) sql.run(statement);
  }

  async ping(): Promise<void> {
    this.sql.all('SELECT 1 AS ok');
  }

  async putProject(project: IProjectRecord): Promise<void> {
    this.sql.run(
      'INSERT INTO projects (id, created_at, body) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body',
      project.id,
      project.createdAt,
      JSON.stringify(project),
    );
  }
  async getProject(id: string): Promise<IProjectRecord | undefined> {
    return one<IProjectRecord>(this.sql.all('SELECT body FROM projects WHERE id = ?', id));
  }
  async listProjects(): Promise<IProjectRecord[]> {
    return many<IProjectRecord>(this.sql.all('SELECT body FROM projects ORDER BY created_at'));
  }

  async putKey(key: IKeyRecord): Promise<void> {
    this.sql.run(
      'INSERT INTO keys (project_id, id, digest, created_at, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id, id) DO UPDATE SET body = excluded.body',
      key.projectId,
      key.id,
      key.digest,
      key.createdAt,
      JSON.stringify(key),
    );
  }
  async getKey(projectId: string, id: string): Promise<IKeyRecord | undefined> {
    return one<IKeyRecord>(
      this.sql.all('SELECT body FROM keys WHERE project_id = ? AND id = ?', projectId, id),
    );
  }
  async findKeyByDigest(digest: string): Promise<IKeyRecord | undefined> {
    return one<IKeyRecord>(this.sql.all('SELECT body FROM keys WHERE digest = ? LIMIT 1', digest));
  }
  async listKeys(projectId: string): Promise<IKeyRecord[]> {
    return many<IKeyRecord>(
      this.sql.all('SELECT body FROM keys WHERE project_id = ? ORDER BY created_at', projectId),
    );
  }

  async admitRun(run: IRunRecord, admission: IAdmission): Promise<TAdmitOutcome> {
    return this.sql.transaction((): TAdmitOutcome => {
      const existing = this.readRun(run.projectId, run.id);
      if (existing) {
        return existing.requestDigest === run.requestDigest
          ? { outcome: 'existing', run: existing }
          : { outcome: 'conflict' };
      }
      const active = Number(
        this.sql.all(
          "SELECT COUNT(*) AS n FROM runs WHERE project_id = ? AND status IN ('queued', 'running')",
          run.projectId,
        )[0]?.n ?? 0,
      );
      if (active >= admission.maxConcurrentRuns)
        return { outcome: 'quota_exceeded', reason: 'concurrency' };
      const used = this.readDay(run.projectId, admission.day);
      if (used.promptTokens + used.completionTokens >= admission.dailyTokenLimit) {
        return { outcome: 'quota_exceeded', reason: 'daily_tokens' };
      }
      this.writeRun(run);
      return { outcome: 'created', run };
    });
  }

  async getRun(projectId: string, runId: string): Promise<IRunRecord | undefined> {
    return this.readRun(projectId, runId);
  }

  async listRuns(projectId: string, limit: number): Promise<IRunRecord[]> {
    return many<IRunRecord>(
      this.sql.all(
        'SELECT body FROM runs WHERE project_id = ? ORDER BY created_at DESC LIMIT ?',
        projectId,
        limit,
      ),
    );
  }

  async claimRun(
    ref: IRunRef,
    owner: string,
    nowIso: string,
    leaseExpiresAt: string,
  ): Promise<IRunRecord | undefined> {
    return this.sql.transaction(() => {
      const run = this.readRun(ref.projectId, ref.runId);
      if (!run || run.status !== 'queued') return undefined;
      const next: IRunRecord = {
        ...run,
        status: 'running',
        startedAt: nowIso,
        lease: { owner, expiresAt: leaseExpiresAt },
      };
      this.writeRun(next);
      return next;
    });
  }

  async requestCancel(ref: IRunRef, nowIso: string): Promise<IRunRecord | undefined> {
    return this.sql.transaction(() => {
      const run = this.readRun(ref.projectId, ref.runId);
      if (!run) return undefined;
      if (run.status === 'queued') {
        const next: IRunRecord = { ...run, status: 'cancelled', finishedAt: nowIso };
        this.writeRun(next);
        return next;
      }
      if (run.status === 'running') {
        const next: IRunRecord = { ...run, cancelRequested: true };
        this.writeRun(next);
        return next;
      }
      return run;
    });
  }

  async settleRun(
    ref: IRunRef,
    owner: string | undefined,
    settlement: ISettlement,
  ): Promise<IRunRecord | undefined> {
    return this.sql.transaction(() => {
      const run = this.readRun(ref.projectId, ref.runId);
      if (!run || run.status !== 'running') return undefined;
      if (owner !== undefined && run.lease?.owner !== owner) return undefined;
      if (owner === undefined && run.lease && run.lease.expiresAt >= settlement.finishedAt)
        return undefined;
      const cancelled = run.cancelRequested === true && settlement.status === 'succeeded';
      const { lease: _lease, ...rest } = run;
      const next: IRunRecord = {
        ...rest,
        status: cancelled ? 'cancelled' : settlement.status,
        finishedAt: settlement.finishedAt,
        ...(!cancelled && settlement.output !== undefined ? { output: settlement.output } : {}),
        ...(settlement.error !== undefined ? { error: settlement.error } : {}),
        ...(settlement.usage !== undefined ? { usage: settlement.usage } : {}),
      };
      this.writeRun(next);
      const day = settlement.finishedAt.slice(0, 10);
      const totals = this.readDay(ref.projectId, day);
      this.sql.run(
        'INSERT INTO usage_days (project_id, day, prompt_tokens, completion_tokens, runs) VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id, day) DO UPDATE SET prompt_tokens = excluded.prompt_tokens, completion_tokens = excluded.completion_tokens, runs = excluded.runs',
        ref.projectId,
        day,
        totals.promptTokens + (settlement.usage?.promptTokens ?? 0),
        totals.completionTokens + (settlement.usage?.completionTokens ?? 0),
        totals.runs + 1,
      );
      return next;
    });
  }

  async findStuckRuns(
    nowIso: string,
    queuedBeforeIso: string,
    limit: number,
  ): Promise<{ queued: IRunRef[]; expired: IRunRef[] }> {
    const ref = (row: TRow): IRunRef => ({
      projectId: String(row.project_id),
      runId: String(row.id),
    });
    return {
      queued: this.sql
        .all(
          "SELECT project_id, id FROM runs WHERE status = 'queued' AND created_at < ? ORDER BY created_at LIMIT ?",
          queuedBeforeIso,
          limit,
        )
        .map(ref),
      expired: this.sql
        .all(
          "SELECT project_id, id FROM runs WHERE status = 'running' AND lease_expires_at < ? ORDER BY created_at LIMIT ?",
          nowIso,
          limit,
        )
        .map(ref),
    };
  }

  async usageForDay(projectId: string, day: string): Promise<IUsageTotals> {
    return this.readDay(projectId, day);
  }

  private readRun(projectId: string, runId: string): IRunRecord | undefined {
    return one<IRunRecord>(
      this.sql.all('SELECT body FROM runs WHERE project_id = ? AND id = ?', projectId, runId),
    );
  }

  private writeRun(run: IRunRecord): void {
    this.sql.run(
      'INSERT INTO runs (project_id, id, status, created_at, lease_expires_at, body) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, id) DO UPDATE SET status = excluded.status, lease_expires_at = excluded.lease_expires_at, body = excluded.body',
      run.projectId,
      run.id,
      run.status,
      run.createdAt,
      run.lease?.expiresAt ?? null,
      JSON.stringify(run),
    );
  }

  private readDay(projectId: string, day: string): IUsageTotals {
    const row = this.sql.all(
      'SELECT prompt_tokens, completion_tokens, runs FROM usage_days WHERE project_id = ? AND day = ?',
      projectId,
      day,
    )[0];
    return {
      promptTokens: Number(row?.prompt_tokens ?? 0),
      completionTokens: Number(row?.completion_tokens ?? 0),
      runs: Number(row?.runs ?? 0),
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
