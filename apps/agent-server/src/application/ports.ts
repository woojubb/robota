import type { IUsage } from '../contracts/index.js';
import type { IApiKey, IDayTotals, IProject, IRun, IRunRef } from '../domain/records.js';

/**
 * Typed record storage: reads, writes and a few named queries, no rules. Everything inside one
 * `transaction` is atomic and isolated from other callers; a throw rolls it back. The API is
 * synchronous because the hosts that own data (a Durable Object, SQLite) are.
 */
export interface IRecordTx {
  getProject(id: string): IProject | undefined;
  putProject(project: IProject): void;
  listProjects(): IProject[];

  getKey(projectId: string, id: string): IApiKey | undefined;
  putKey(key: IApiKey): void;
  findKeyByDigest(digest: string): IApiKey | undefined;
  listKeys(projectId: string): IApiKey[];

  getRun(projectId: string, runId: string): IRun | undefined;
  putRun(run: IRun): void;
  /** Newest first. */
  listRuns(projectId: string, limit: number): IRun[];
  countActiveRuns(projectId: string): number;
  /** Queued runs created before `iso`, oldest first. */
  queuedBefore(iso: string, limit: number): IRunRef[];
  /** Running runs whose lease expired before `iso`. */
  leaseExpiredBefore(iso: string, limit: number): IRunRef[];

  getDay(projectId: string, day: string): IDayTotals;
  putDay(projectId: string, day: string, totals: IDayTotals): void;
}

export interface IRecordStorage {
  transaction<T>(fn: (tx: IRecordTx) => T): T;
}

/**
 * Delivers a queued run to an executor: at least once. Execution is at most once because a run can
 * only be claimed once, so a duplicate or late delivery finds nothing to do.
 */
export interface IRunDispatcher {
  /** Never throws; a lost dispatch is found again by recovery. */
  dispatch(ref: IRunRef): void;
}

export type TExecutionFailure = 'provider_unavailable' | 'execution_failed' | 'cancelled';

export class ExecutionError extends Error {
  constructor(
    readonly code: TExecutionFailure,
    message: string,
  ) {
    super(message);
    this.name = 'ExecutionError';
  }
}

/** Runs one capability. Holds whatever credentials the capability needs; the caller supplies the request only. */
export interface ICapabilityExecutor {
  readonly capability: string;
  /** False when a credential is missing, so the gateway can refuse before queueing. */
  isAvailable(): boolean;
  execute(request: unknown, signal: AbortSignal): Promise<{ result: unknown; usage: IUsage }>;
}
