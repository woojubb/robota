import type { IUsage } from '../contracts/index.js';
import type { ICapability } from '../domain/capability.js';
import type { IApiKey, IDayTotals, IProject, IRun, IRunRef } from '../domain/records.js';
import type { TRouteAuth } from '../contracts/index.js';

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

/** `unavailable`: the executor cannot run now (a credential is missing); `failed`: it ran and did not finish. */
export type TExecutionFailure = 'unavailable' | 'failed' | 'cancelled';

export class ExecutionError extends Error {
  constructor(
    readonly code: TExecutionFailure,
    message: string,
    /** What was already spent when the run stopped, when the executor can tell. */
    readonly usage?: IUsage,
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

/** A capability as a gateway offers it: the gateway may not hold the executor, only know whether it can run. */
export interface ICapabilityOffer {
  capability: ICapability;
  isAvailable(): boolean;
}

/** A capability together with the executor that runs it, for a host that does both. */
export interface ICapabilityBinding {
  capability: ICapability;
  executor: ICapabilityExecutor;
}

export function offerOf(binding: ICapabilityBinding): ICapabilityOffer {
  return { capability: binding.capability, isAvailable: () => binding.executor.isAvailable() };
}

export type TPrincipal =
  | { kind: 'anonymous' }
  | { kind: 'operator'; subject: string }
  | { kind: 'project'; project: IProject; key: IApiKey };

/**
 * Turns a request's credential into a principal and checks it against what the route requires. A
 * deployment replaces it to bring its own operator sign-in; project keys stay with the directory.
 */
export interface IAuthenticator {
  authenticate(authorization: string | null, required: TRouteAuth): Promise<TPrincipal>;
}

/**
 * Where a host sends failures it hides from callers (an unexpected error behind a 500). The library
 * never writes to a console itself; the composition root decides where these go.
 */
export type TReportError = (error: unknown, context: string) => void;
