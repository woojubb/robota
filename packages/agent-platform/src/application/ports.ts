/**
 * Driven ports: what the application needs from the deployment around it. Each is an extension point a
 * deployment may replace without changing the kit.
 */
import type {
  IAccountView,
  ILimits,
  IRunEvent,
  IResourceEvent,
  IUsage,
  TRouteAuth,
  TRouteName,
} from '../contracts/index.js';
import type { TSettlementRecord } from '../domain/settlement.js';
import type { ICapability } from '../domain/capability.js';
import type { ISecretBox } from '../kernel/secret-box.js';
import type { IAccountState } from './services.js';
import type {
  IAccount,
  IApiKey,
  IConnection,
  IConnectionAttention,
  IConnectionSecret,
  IDayTotals,
  IProject,
  IRun,
  IRunRef,
  IWebhook,
} from '../domain/records.js';

// Storage. A transaction is serializable: its reads and writes are isolated from every other
// transaction, and a throw rolls it back. Directory and run records are separate ports, one per concern.
// A run store also answers `getProject`, because admission reads the project in the run's transaction;
// a deployment that keeps identities elsewhere keeps a projection of projects next to its runs.

export interface IDirectoryRecords {
  getProject(id: string): Promise<IProject | undefined>;
  putProject(project: IProject): Promise<void>;
  listProjects(): Promise<IProject[]>;
  /** Oldest first, as `listProjects`. */
  listProjectsByOwner(ownerId: string): Promise<IProject[]>;
  getKey(projectId: string, id: string): Promise<IApiKey | undefined>;
  putKey(key: IApiKey): Promise<void>;
  findKeyByDigest(digest: string): Promise<IApiKey | undefined>;
  listKeys(projectId: string): Promise<IApiKey[]>;
  getConnection(projectId: string, name: string): Promise<IConnection | undefined>;
  putConnection(connection: IConnection): Promise<void>;
  deleteConnection(projectId: string, name: string): Promise<void>;
  /** By name. */
  listConnections(projectId: string): Promise<IConnection[]>;
  /**
   * Remove the project and every row that belongs to it: its keys, connections, webhook, runs and day
   * usage. The run event log is not touched; it holds ids and usage only. Unknown ids are ignored.
   */
  deleteProject(id: string): Promise<void>;
  /** Running work and unresolved queued or waiting reserved work must finish before deletion. */
  hasBlockingRun(projectId: string): Promise<boolean>;
}

export interface IRunRecords {
  listProjectsByOwner(ownerId: string): Promise<IProject[]>;
  /** Settlements and the work they authorize share one serializable commit. */
  getSettlement(accountId: string, key: string): Promise<TSettlementRecord | undefined>;
  putSettlement(accountId: string, key: string, value: TSettlementRecord): Promise<void>;
  /** Admission reads the project's status and limits in the same transaction as the run it admits. */
  getProject(id: string): Promise<IProject | undefined>;
  /** The project's owner, whose day is counted by their address. */
  getAccount(id: string): Promise<IAccount | undefined>;
  /**
   * An executor reads the connections of the run it holds, and saves secrets it refreshed, checked
   * against its lease in one transaction.
   */
  getConnection(projectId: string, name: string): Promise<IConnection | undefined>;
  putConnection(connection: IConnection): Promise<void>;
  /** The bytes every connection of an account's projects takes as stored. */
  ownedConnectionBytes(ownerId: string): Promise<number>;
  getRun(projectId: string, runId: string): Promise<IRun | undefined>;
  /** Permanently blocks future submissions under one project run id. */
  getRetiredRun(projectId: string, runId: string): Promise<string | undefined>;
  /** Count one project's fences, or the whole store's when the project is omitted. */
  countRetiredRuns(projectId?: string): Promise<number>;
  putRetiredRun(projectId: string, runId: string, identity: string): Promise<void>;
  putRun(run: IRun): Promise<void>;
  /** Newest first by `createdAt`, then by id; `before` is an exclusive bound on that order. */
  listRuns(
    projectId: string,
    options: { limit: number; before?: { createdAt: string; id: string } },
  ): Promise<IRun[]>;
  countActiveRuns(projectId: string): Promise<number>;
  /** Queued and running runs across every project, optionally restricted to one executor pool. */
  countAllActiveRuns(reserved?: boolean): Promise<number>;
  /** Active reservations of one owner, including the units held by running segments only. */
  activeReservations(
    ownerId: string,
  ): Promise<{ projectId: string; capability: string; held: number }[]>;
  /**
   * The units of `capability` settled on `day` over every account's usage rows, which a member's
   * settled segments add to next to their project's; projects an operator created for no one are not
   * counted, and deleting a project or an account takes nothing off the sum.
   */
  sumOwnedDay(day: string, capability: string): Promise<number>;
  /** The runs admitted on `day` over every account's usage rows, whatever the capability. */
  countOwnedRuns(day: string): Promise<number>;
  /** Removes every account's usage rows of the days before `day`; those of projects stay. */
  dropOwnedDaysBefore(day: string): Promise<void>;
  /** Queued runs created before `iso`, oldest first. */
  queuedBefore(iso: string, limit: number): Promise<IRunRef[]>;
  /** Running runs whose lease expired before `iso`. */
  leaseExpiredBefore(iso: string, limit: number): Promise<IRunRef[]>;
  /** Finished runs whose `finishedAt` is before `iso`, oldest first. */
  finishedBefore(iso: string, limit: number): Promise<IRunRef[]>;
  /** At most `limit` runs of one end user, in any order. */
  endUserRuns(projectId: string, endUserId: string, limit: number): Promise<IRunRef[]>;
  /** Removes one run; its usage and its events stay. */
  deleteRun(projectId: string, runId: string): Promise<void>;
  /** Runs waiting for their caller whose action expired before `iso`. */
  actionExpiredBefore(iso: string, limit: number): Promise<IRunRef[]>;
  getDay(projectId: string, day: string, capability: string): Promise<IDayTotals>;
  putDay(projectId: string, day: string, capability: string, totals: IDayTotals): Promise<void>;
  listDay(projectId: string, day: string): Promise<Record<string, IDayTotals>>;
  /**
   * Append to the run event log. Sequence numbers must become visible in commit order: a reader that saw
   * `n` never later sees a smaller one, or a billing export reading by `after` would skip events. A
   * single-writer store meets this as is; a concurrent database takes the number from a counter row
   * updated inside the transaction, which orders the writers that append.
   */
  appendEvent(event: Omit<IRunEvent, 'seq'>): Promise<void>;
  readEvents(after: number, limit: number): Promise<IRunEvent[]>;
  /** Read only completed work and independent application observations for this UTC range. */
  visitResources(
    projectId: string,
    from: string,
    through: string,
    visit: (event: IRunEvent | IResourceEvent) => void,
  ): Promise<void>;
  getResource(projectId: string, id: string): Promise<IResourceEvent | undefined>;
  putResource(projectId: string, event: IResourceEvent): Promise<void>;
}

export interface ITransactional<TTx> {
  transaction<T>(fn: (tx: TTx) => Promise<T>): Promise<T>;
}

/** A store that holds both kinds of record; the adapters in this kit do. */
export interface IAccountRecords {
  getAccount(id: string): Promise<IAccount | undefined>;
  /** By the normalized email; at most one account has it. */
  findAccountByEmail(email: string): Promise<IAccount | undefined>;
  putAccount(account: IAccount): Promise<void>;
  /** Oldest first. */
  listAccounts(): Promise<IAccount[]>;
  /**
   * Removes the account and its private settlement records. Its projects are removed with
   * `deleteProject`, and its daily usage rows stay.
   */
  deleteAccount(id: string): Promise<void>;
  /** Unconfirmed accounts created before `iso`, oldest first, at most `limit`. */
  listUnconfirmedBefore(iso: string, limit: number): Promise<IAccount[]>;
  /**
   * The addresses that may have no account here, each kept only as a digest, so a ban outlives the
   * account it was made on without keeping whose it was.
   */
  isBannedAddress(digest: string): Promise<boolean>;
  setBannedAddress(digest: string, banned: boolean): Promise<void>;
  listBannedAddresses(): Promise<string[]>;
}

export interface IWebhookRecords {
  getWebhook(projectId: string): Promise<IWebhook | undefined>;
  putWebhook(webhook: IWebhook): Promise<void>;
  deleteWebhook(projectId: string): Promise<void>;
  listWebhooks(): Promise<IWebhook[]>;
  /** One project's events after `after`, in sequence order. */
  readProjectEvents(projectId: string, after: number, limit: number): Promise<IRunEvent[]>;
  /** The newest event's sequence number, or 0. */
  lastEventSeq(): Promise<number>;
}

export type IRecordTx = IDirectoryRecords & IRunRecords & IAccountRecords & IWebhookRecords;
export type IRecordStorage = ITransactional<IRecordTx>;

// Admission. The default policy enforces the project's limits; a deployment brings plans, monthly
// quotas or prepaid credit by replacing it.

export interface ICapacityLimits {
  runs: number;
  units: number;
  concurrent: number;
}

export interface IReservedCapacity {
  project: ICapacityLimits;
  account: ICapacityLimits;
}

/** Deployment-owned allocation. Both identifiers are from the directory. */
export type TReservation = (ownerId: string, projectId: string) => IReservedCapacity | undefined;

export interface IAdmissionInput {
  reserved?: true;
  project: IProject;
  capability: string;
  /** The key of the day rows that count the project's owner; absent for a project an operator made. */
  accountKey?: string;
  /** Whether a run is being submitted, rather than a further segment of one already admitted. */
  newRun: boolean;
  now: string;
  records: Pick<
    IRunRecords,
    | 'countActiveRuns'
    | 'countAllActiveRuns'
    | 'activeReservations'
    | 'sumOwnedDay'
    | 'countOwnedRuns'
    | 'getDay'
    | 'listDay'
  >;
}

/** Why a run may not start now, as its caller is told. */
export interface IRefusal {
  /** Which limit: one of `LIMIT_REASONS`, or a name of the deployment's own. */
  reason: string;
  message: string;
  /** When a limit of the day starts over; without it the caller may try again shortly. */
  resetsAt?: string;
}

export interface IAdmissionPolicy {
  /** The host's optional allocation of a separate pool, fixed for the life of each run. */
  reserved?: TReservation;
  /**
   * Undefined admits the run. It runs inside the admission transaction, so it should read from
   * `records` and keep slow external calls out: a single-writer store holds every other transaction
   * while it waits.
   */
  check(input: IAdmissionInput): Promise<IRefusal | undefined>;
  /**
   * The units the segment about to start may use before it would pass a limit this policy keeps;
   * undefined when it keeps none on units. It runs inside the transaction that claims the segment.
   */
  allowance(input: IAdmissionInput): Promise<number | undefined>;
}

// Dispatch.

/**
 * Delivers a queued run to an executor, at least once. It resolves when a worker or queue accepted the
 * run, not when the run finished; a rejected or lost dispatch is found again by recovery. Execution is
 * still at most once, because a run can be claimed only once.
 */
export interface IRunDispatcher {
  /** Rejects with `ExecutorBusyError` when no executor can take the run right now. */
  dispatch(ref: IRunRef): Promise<void>;
}

/**
 * No executor could take the run right now, as while one drains for a deploy. The run stays queued and a
 * sweep dispatches it again, so this is backpressure to wait out, not a failure to report.
 */
export class ExecutorBusyError extends Error {
  constructor(message = 'No executor can take the run right now') {
    super(message);
    this.name = 'ExecutorBusyError';
  }
}

/** Report a failed dispatch, but not one that only found the executors busy. */
export function reportDispatchFailure(report: TReportError | undefined, error: unknown): void {
  if (!(error instanceof ExecutorBusyError)) report?.(error, 'dispatch');
}

// Mail. The kit composes the mails an account needs and hands them to the deployment's mailer; how they
// leave (an API, SMTP, a queue) is the deployment's own.

export interface IMail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface IMailer {
  /** Rejects when the mail could not be handed on; the gateway reports it and carries on. */
  send(mail: IMail): Promise<void>;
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

/** What a segment starts from, and how it reports progress. */
export interface IExecutionContext {
  /** The run this segment belongs to, for an executor to name when it calls services on the run's behalf. */
  run: IRunRef;
  /**
   * Where this segment resumes: the state the previous segment saved when it asked its caller for an
   * answer, or, on a run's first segment, the state of the run it continues (`previousRunId`).
   */
  state?: unknown;
  /** The caller's answer to the action the previous segment asked; absent on a run's first segment. */
  answer?: unknown;
  /**
   * The most units this segment may use; absent when no limit bounds it. The kit cannot take back what
   * was spent, so a capability stops before a step that would go past it and fails with a reason.
   */
  allowance?: number;
  /**
   * A connection of the run's project, with its secrets, such as an MCP server's credential headers;
   * undefined when the project has none by that name. Only the executor holding the run can read it.
   */
  connection(name: string): Promise<IConnectionSecret | undefined>;
  /**
   * Leave, or clear with `undefined`, a public note on one of the run's project connections for the
   * people who manage it, such as a service asking for more consent.
   */
  flagConnection(name: string, attention: IConnectionAttention | undefined): Promise<void>;
  /**
   * Claim, for `ms`, the renewal of one of the run's project connections, so only one run renews at a
   * time. False while another run holds the claim: that run is renewing, so read the connection again.
   */
  claimConnectionRenewal(name: string, ms: number): Promise<boolean>;
  /**
   * Replace the secrets of one of the run's project connections, such as tokens the executor refreshed.
   * Resolves false when the connection changed since `since` (its `updatedAt` as read), so the executor
   * reads it again rather than overwriting a newer change.
   */
  saveConnectionSecrets(
    name: string,
    secrets: Record<string, string>,
    since: string,
  ): Promise<boolean>;
  /**
   * Note what this segment will have used once the paid step it is about to take is charged, all of the
   * segment so far included. It is counted only when the segment ends without saying what it used, as
   * when its executor vanishes in the middle of the step. Await it before the step: when the run was
   * cancelled or lost meanwhile, the signal is aborted by then.
   */
  spending(usage: IUsage): Promise<void>;
  /**
   * True confirms persistence of these public steps. On a missing acknowledgement the executor
   * may continue while its signal is live. Never treat an unconfirmed step as delivered.
   */
  report(steps: unknown[]): Promise<boolean>;
}

/**
 * How a segment ended: the result (with a state a later run may continue from), or an action the caller
 * must answer before the run continues from `state`. Usage is this segment's own.
 */
export type TExecutionOutcome<TResult = unknown> =
  | { result: TResult; usage: IUsage; state?: unknown }
  | { action: unknown; state: unknown; usage: IUsage };

/** Runs one capability. Holds whatever credentials it needs; the caller supplies only the request. */
export interface ICapabilityExecutor<TRequest = unknown, TResult = unknown> {
  readonly capability: string;
  /** False when a credential is missing, so a gateway can refuse before queueing. */
  isAvailable(): boolean;
  execute(
    request: TRequest,
    signal: AbortSignal,
    context: IExecutionContext,
  ): Promise<TExecutionOutcome<TResult>>;
}

/**
 * A capability with the executor that runs it, for a host that does both. Its request type is erased so
 * a host can hold bindings of different capabilities; `defineBinding` checks that the two halves match.
 */
export interface ICapabilityBinding {
  capability: ICapability;
  executor: ICapabilityExecutor<never, unknown>;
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
): ICapabilityBinding {
  return assertBinding({ capability, executor });
}

/** Refuse a binding whose executor serves another capability than the one it is paired with. */
export function assertBinding(binding: ICapabilityBinding): ICapabilityBinding {
  if (binding.capability.id !== binding.executor.capability) {
    throw new Error(
      `Executor for ${binding.executor.capability} cannot serve ${binding.capability.id}`,
    );
  }
  return binding;
}

export function offerOf(binding: ICapabilityBinding): ICapabilityOffer {
  return { capability: binding.capability, isAvailable: () => binding.executor.isAvailable() };
}

// Identity and access.

export type TPrincipal =
  | { kind: 'anonymous' }
  | { kind: 'operator'; subject: string; claims: Record<string, unknown> }
  | {
      kind: 'account';
      account: IAccountView;
      /** An admin account holds the operator's powers. */
      admin: boolean;
      subject: string;
      claims: Record<string, unknown>;
    }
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

/** Exchanges a credential for a browser session; the gateway carries the value in a cookie. */
export interface ISessions {
  readonly cookieName: string;
  readonly maxAgeSeconds: number;
  /** Whether sign-in is offered at all. */
  readonly offered: boolean;
  /** A session for an email and password, or undefined when the pair signs no one in. */
  open(
    email: string,
    password: string,
  ): Promise<{ value: string; account: IAccountState } | undefined>;
  /** A session for an account that just signed up or changed its password. */
  issue(account: IAccountState): Promise<string>;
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
  /**
   * The projects a principal may see in listings (projects, events). Undefined means all; a deployment
   * with operators scoped to their own projects narrows it.
   */
  visibleProjects?(principal: TPrincipal): Promise<readonly string[] | undefined>;
}

// Observability.

/** Where hosts send failures they hide from callers. The kit never writes to a console itself. */
export type TReportError = (error: unknown, context: string) => void;

export interface IDirectoryOptions {
  /** Read-only presentation of the admission policy's allocation. Never written to the project. */
  reserved?: TReservation;
  /** Prefix of issued API key secrets. */
  keyPrefix?: string;
  defaultLimits?: ILimits;
  /** Limits of a project a member creates for themselves; an operator may raise them later. */
  memberLimits?: ILimits;
  /** How many projects one account may own. */
  maxProjectsPerAccount?: number;
  /** How many connections one project may define. */
  maxConnectionsPerProject?: number;
  /** Require explicit deletion before a name is reused for a different kind of connection. */
  lockConnectionKinds?: boolean;
  newProjectId?: () => string;
  /** Seals connection secrets; without it a connection can be stored only without secrets. */
  secretBox?: ISecretBox;
  /** Called once a project is removed and its transaction committed, so waiters on its runs end. */
  onProjectRemoved?: (projectId: string) => void;
}

export interface IAccountsOptions {
  /** Whether anyone may sign up; when closed only an operator creates accounts. Default open. */
  signUp?: boolean;
  minPasswordLength?: number;
  /** Called for each project removed with its account, once the transaction committed. */
  onProjectRemoved?: (projectId: string) => void;
}
