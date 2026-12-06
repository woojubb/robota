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

/** The reference adapter: tests and local runs use it, and the conformance suite defines its behavior. */
export class MemoryStore implements IPlatformStore {
  private readonly projects = new Map<string, IProjectRecord>();
  private readonly keys = new Map<string, IKeyRecord>();
  private readonly runs = new Map<string, IRunRecord>();
  private readonly days = new Map<string, IUsageTotals>();

  async ping(): Promise<void> {}

  async putProject(project: IProjectRecord): Promise<void> {
    this.projects.set(project.id, structuredClone(project));
  }
  async getProject(id: string): Promise<IProjectRecord | undefined> {
    return clone(this.projects.get(id));
  }
  async listProjects(): Promise<IProjectRecord[]> {
    return [...this.projects.values()]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((project) => structuredClone(project));
  }

  async putKey(key: IKeyRecord): Promise<void> {
    this.keys.set(`${key.projectId}/${key.id}`, structuredClone(key));
  }
  async getKey(projectId: string, id: string): Promise<IKeyRecord | undefined> {
    return clone(this.keys.get(`${projectId}/${id}`));
  }
  async findKeyByDigest(digest: string): Promise<IKeyRecord | undefined> {
    for (const key of this.keys.values()) if (key.digest === digest) return structuredClone(key);
    return undefined;
  }
  async listKeys(projectId: string): Promise<IKeyRecord[]> {
    return [...this.keys.values()]
      .filter((key) => key.projectId === projectId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((key) => structuredClone(key));
  }

  async admitRun(run: IRunRecord, admission: IAdmission): Promise<TAdmitOutcome> {
    const existing = this.runs.get(runKey(run));
    if (existing) {
      return existing.requestDigest === run.requestDigest
        ? { outcome: 'existing', run: structuredClone(existing) }
        : { outcome: 'conflict' };
    }
    let active = 0;
    for (const other of this.runs.values()) {
      if (
        other.projectId === run.projectId &&
        (other.status === 'queued' || other.status === 'running')
      ) {
        active += 1;
      }
    }
    if (active >= admission.maxConcurrentRuns) {
      return { outcome: 'quota_exceeded', reason: 'concurrency' };
    }
    const used = this.days.get(dayKey(run.projectId, admission.day));
    if (used && used.promptTokens + used.completionTokens >= admission.dailyTokenLimit) {
      return { outcome: 'quota_exceeded', reason: 'daily_tokens' };
    }
    this.runs.set(runKey(run), structuredClone(run));
    return { outcome: 'created', run: structuredClone(run) };
  }

  async getRun(projectId: string, runId: string): Promise<IRunRecord | undefined> {
    return clone(this.runs.get(`${projectId}/${runId}`));
  }

  async listRuns(projectId: string, limit: number): Promise<IRunRecord[]> {
    return [...this.runs.values()]
      .filter((run) => run.projectId === projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((run) => structuredClone(run));
  }

  async claimRun(
    ref: IRunRef,
    owner: string,
    nowIso: string,
    leaseExpiresAt: string,
  ): Promise<IRunRecord | undefined> {
    const run = this.runs.get(`${ref.projectId}/${ref.runId}`);
    if (!run || run.status !== 'queued') return undefined;
    run.status = 'running';
    run.startedAt = nowIso;
    run.lease = { owner, expiresAt: leaseExpiresAt };
    return structuredClone(run);
  }

  async requestCancel(ref: IRunRef, nowIso: string): Promise<IRunRecord | undefined> {
    const run = this.runs.get(`${ref.projectId}/${ref.runId}`);
    if (!run) return undefined;
    if (run.status === 'queued') {
      run.status = 'cancelled';
      run.finishedAt = nowIso;
    } else if (run.status === 'running') {
      run.cancelRequested = true;
    }
    return structuredClone(run);
  }

  async settleRun(
    ref: IRunRef,
    owner: string | undefined,
    settlement: ISettlement,
  ): Promise<IRunRecord | undefined> {
    const run = this.runs.get(`${ref.projectId}/${ref.runId}`);
    if (!run || run.status !== 'running') return undefined;
    if (owner !== undefined && run.lease?.owner !== owner) return undefined;
    if (owner === undefined && run.lease && run.lease.expiresAt >= settlement.finishedAt) {
      return undefined;
    }
    const cancelled = run.cancelRequested === true && settlement.status === 'succeeded';
    run.status = cancelled ? 'cancelled' : settlement.status;
    run.finishedAt = settlement.finishedAt;
    if (!cancelled && settlement.output !== undefined) run.output = settlement.output;
    if (settlement.error !== undefined) run.error = settlement.error;
    if (settlement.usage !== undefined) run.usage = settlement.usage;
    delete run.lease;
    const key = dayKey(run.projectId, settlement.finishedAt.slice(0, 10));
    const totals = this.days.get(key) ?? { promptTokens: 0, completionTokens: 0, runs: 0 };
    totals.runs += 1;
    totals.promptTokens += settlement.usage?.promptTokens ?? 0;
    totals.completionTokens += settlement.usage?.completionTokens ?? 0;
    this.days.set(key, totals);
    return structuredClone(run);
  }

  async findStuckRuns(
    nowIso: string,
    queuedBeforeIso: string,
    limit: number,
  ): Promise<{ queued: IRunRef[]; expired: IRunRef[] }> {
    const queued: IRunRef[] = [];
    const expired: IRunRef[] = [];
    for (const run of this.runs.values()) {
      const ref = { projectId: run.projectId, runId: run.id };
      if (run.status === 'queued' && run.createdAt < queuedBeforeIso && queued.length < limit) {
        queued.push(ref);
      } else if (
        run.status === 'running' &&
        run.lease !== undefined &&
        run.lease.expiresAt < nowIso &&
        expired.length < limit
      ) {
        expired.push(ref);
      }
    }
    return { queued, expired };
  }

  async usageForDay(projectId: string, day: string): Promise<IUsageTotals> {
    return {
      ...(this.days.get(dayKey(projectId, day)) ?? {
        promptTokens: 0,
        completionTokens: 0,
        runs: 0,
      }),
    };
  }
}

function runKey(run: IRunRecord): string {
  return `${run.projectId}/${run.id}`;
}
function dayKey(projectId: string, day: string): string {
  return `${projectId}/${day}`;
}
function clone<T>(value: T | undefined): T | undefined {
  return value === undefined ? undefined : structuredClone(value);
}
