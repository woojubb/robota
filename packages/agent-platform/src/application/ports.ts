/**
 * Driven ports: what the application needs from the deployment around it. Each is an extension point a
 * deployment may replace without changing the kit.
 */
import type { ILimits, IRunEvent, IUsage, TRouteAuth, TRouteName } from '../contracts/index.js';
import type { ICapability } from '../domain/capability.js';
import type { IApiKey, IDayTotals, IProject, IRun, IRunRef } from '../domain/records.js';

// Storage. A transaction is serializable: its reads and writes are isolated from every other
// transaction, and a throw rolls it back. Directory and run records are separate ports so a deployment
// can keep identities in one store and runs in another.

export interface IDirectoryRecords {
  getProject(id: string): Promise<IProject | undefined>;
  putProject(project: IProject): Promise<void>;
  listProjects(): Promise<IProject[]>;
  getKey(projectId: string, id: string): Promise<IApiKey | undefined>;
  putKey(key: IApiKey): Promise<void>;
  findKeyByDigest(digest: string): Promise<IApiKey | undefined>;
  listKeys(projectId: string): Promise<IApiKey[]>;
}

export interface IRunRecords {
  /** Admission reads the project's status and limits in the same transaction as the run it admits. */
  getProject(id: string): Promise<IProject | undefined>;
  getRun(projectId: string, runId: string): Promise<IRun | undefined>;
  putRun(run: IRun): Promise<void>;
  /** Newest first; `before` is an exclusive `createdAt` bound. */
  listRuns(projectId: string, options: { limit: number; before?: string }): Promise<IRun[]>;
  countActiveRuns(projectId: string): Promise<number>;
  /** Queued runs created before `iso`, oldest first. */
  queuedBefore(iso: string, limit: number): Promise<IRunRef[]>;
  /** Running runs whose lease expired before `iso`. */
  leaseExpiredBefore(iso: string, limit: number): Promise<IRunRef[]>;
  getDay(projectId: string, day: string, capability: string): Promise<IDayTotals>;
  putDay(projectId: string, day: string, capability: string, totals: IDayTotals): Promise<void>;
  listDay(projectId: string, day: string): Promise<Record<string, IDayTotals>>;
  /** Append to the run event log; the store assigns increasing sequence numbers. */
  appendEvent(event: Omit<IRunEvent, 'seq'>): Promise<void>;
  readEvents(after: number, limit: number): Promise<IRunEvent[]>;
}

export interface ITransactional<TTx> {
  transaction<T>(fn: (tx: TTx) => Promise<T>): Promise<T>;
}

/** A store that holds both kinds of record; the adapters in this kit do. */
export type IRecordTx = IDirectoryRecords & IRunRecords;
export type IRecordStorage = ITransactional<IRecordTx>;

// Admission. The default policy enforces the project's limits; a deployment brings plans, monthly
// quotas or prepaid credit by replacing it.

export interface IAdmissionInput {
  project: IProject;
  capability: string;
  now: string;
  records: Pick<IRunRecords, 'countActiveRuns' | 'getDay' | 'listDay'>;
}

export interface IAdmissionPolicy {
  /** Undefined admits the run; a string refuses it with that message. */
  check(input: IAdmissionInput): Promise<string | undefined>;
}

// Dispatch.

/**
 * Delivers a queued run to an executor, at least once. It resolves when a worker or queue accepted the
 * run, not when the run finished; a rejected or lost dispatch is found again by recovery. Execution is
 * still at most once, because a run can be claimed only once.
 */
export interface IRunDispatcher {
  dispatch(ref: IRunRef): Promise<void>;
}

/** Keeps work alive after a response was sent, where the runtime needs to be told (an edge runtime). */
export type TDefer = (work: Promise<unknown>) => void;

// Execution.

export type TExecutionFailure = 'failed' | 'unavailable' | 'cancelled';

export class ExecutionError extends Error {
  readonly usage?: IUsage;
  readonly reason?: string;

  constructor(
    readonly code: TExecutionFailure,
    message: string,
    /** `usage`: what was already spent, when the executor can tell. `reason`: a namespaced detail. */
    detail: { usage?: IUsage; reason?: string } = {},
  ) {
    super(message);
    this.name = 'ExecutionError';
    if (detail.usage) this.usage = detail.usage;
    if (detail.reason) this.reason = detail.reason;
  }
}

/** Runs one capability. Holds whatever credentials it needs; the caller supplies only the request. */
export interface ICapabilityExecutor<TRequest = unknown, TResult = unknown> {
  readonly capability: string;
  /** False when a credential is missing, so a gateway can refuse before queueing. */
  isAvailable(): boolean;
  execute(request: TRequest, signal: AbortSignal): Promise<{ result: TResult; usage: IUsage }>;
}

/** A capability with the executor that runs it, for a host that does both. */
export interface ICapabilityBinding<TRequest = unknown, TResult = unknown> {
  capability: ICapability<TRequest>;
  executor: ICapabilityExecutor<TRequest, TResult>;
}

/** A capability as a gateway offers it: it may not hold the executor, only know whether it can run. */
export interface ICapabilityOffer {
  capability: ICapability;
  isAvailable(): boolean;
}

/** Pair a capability with its executor, checking that both name the same capability. */
export function defineBinding<TRequest, TResult>(
  capability: ICapability<TRequest>,
  executor: ICapabilityExecutor<TRequest, TResult>,
): ICapabilityBinding<TRequest, TResult> {
  if (capability.id !== executor.capability) {
    throw new Error(`Executor for ${executor.capability} cannot serve ${capability.id}`);
  }
  return { capability, executor };
}

export function offerOf(binding: ICapabilityBinding): ICapabilityOffer {
  return { capability: binding.capability, isAvailable: () => binding.executor.isAvailable() };
}

// Identity and access.

export type TPrincipal =
  | { kind: 'anonymous' }
  | { kind: 'operator'; subject: string; claims: Record<string, unknown> }
  | {
      kind: 'project';
      project: IProject;
      keyId: string;
      subject: string;
      claims: Record<string, unknown>;
    };

/**
 * Turns a request's credentials into a principal: anonymous without any, a refusal for invalid ones.
 * A deployment replaces it to bring its own sign-in (sessions, signed requests, mutual TLS).
 */
export interface IAuthenticator {
  authenticate(req: Request): Promise<TPrincipal>;
}

export interface IAccess {
  route: TRouteName;
  /** What the route requires at least. */
  auth: TRouteAuth;
  /** The project the call is about, when there is one. */
  projectId?: string;
}

/** Decides whether a principal may make a call; throws `unauthenticated` or `forbidden` when not. */
export interface IAuthorizer {
  authorize(principal: TPrincipal, access: IAccess): Promise<void>;
}

// Observability.

/** Where hosts send failures they hide from callers. The kit never writes to a console itself. */
export type TReportError = (error: unknown, context: string) => void;

export interface IDirectoryOptions {
  /** Prefix of issued API key secrets. */
  keyPrefix?: string;
  defaultLimits?: ILimits;
  newProjectId?: () => string;
}
