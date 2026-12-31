/**
 * The versioned wire contract. Gateways, clients and consoles share it, and a caller needs nothing
 * else: routes, bodies, views and error codes are all declared here.
 */
import { ERROR_CODES, type TErrorCode } from '../kernel/errors.js';
import type { IResourceMeasure } from './resources.js';

export { ERROR_CODES, type TErrorCode };
export const CONTRACT_VERSION = 'v1';
/** Inclusive so one report can cover an entire leap year. */
export const MAX_RESOURCE_DAYS = 366;
export type * from './resources.js';
export type * from './supply.js';

export const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
/** The pattern in words, for whoever broke it. */
export const RUN_ID_RULE = '8 to 64 characters: letters, digits, _ or -';
/** A connection's name: what a run's request refers to it by. */
export const CONNECTION_NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
/** Project and key ids are opaque to callers; a deployment may choose its own format. */
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** Whom a run is for: an opaque id the project makes up, with no room for an address. */
export const END_USER_ID_PATTERN = ID_PATTERN;
export const END_USER_ID_RULE = '1 to 64 characters: letters, digits, _ or -';

/** Default UTF-8 request budget. Retirement reserves its compact submission envelope separately. */
export const MAX_BODY_BYTES = 128 * 1024;

export interface IErrorBody {
  error: {
    code: TErrorCode;
    message: string;
    /**
     * On `quota_exceeded`, the limit from `LIMIT_REASONS` or the deployment.
     * On `forbidden`, an option may be `project_restricted` or `deployment_disabled`.
     */
    reason?: string;
    /** When a daily limit starts over. Absent: a concurrency limit may clear or a permanent cap needs intervention. */
    resetsAt?: string;
  };
}

/** Reasons a run, answer, or retirement can be refused by a limit. */
export const LIMIT_REASONS = [
  // As many runs at work as the project may have, or the deployment over every project.
  'project-runs',
  'deployment-runs',
  // The project's day, for the capability.
  'project-units',
  // The day of the account that owns the project, over all its projects.
  'account-units',
  'account-runs',
  // The day every account shares.
  'shared-units',
  'shared-runs',
  // Permanent per-project fences on retired run ids.
  'project-retired-ids',
  'service-retired-ids',
] as const;
export type TLimitReason = (typeof LIMIT_REASONS)[number];

export type TProjectStatus = 'active' | 'suspended';

/** What a project may spend. A unit is whatever a capability meters; the daily limit applies per capability. */
export interface ILimits {
  maxConcurrentRuns: number;
  dailyUnitLimit: number;
}

/**
 * Submitting a run: a capability id and that capability's own request, validated by the capability.
 * `previousRunId` continues an earlier succeeded run of the same capability in the same project: the new
 * run starts from what that run saved (for an agent, its conversation).
 */
export interface ISubmitRunBody {
  capability: string;
  request: unknown;
  previousRunId?: string;
  /**
   * Whom this run is for, when the project serves people of its own. Only a run for the same one, or for
   * no one when this is for no one, can be continued.
   */
  endUserId?: string;
}

/**
 * `requires_action`: the run stopped to ask its caller for something (for an agent, the results of the
 * caller's own tools) and continues once answered. It holds no executor meanwhile.
 */
export const RUN_STATUSES = [
  'queued',
  'running',
  'requires_action',
  'succeeded',
  'failed',
  'cancelled',
] as const;
export type TRunStatus = (typeof RUN_STATUSES)[number];
export const TERMINAL_RUN_STATUSES: readonly TRunStatus[] = ['succeeded', 'failed', 'cancelled'];

/**
 * Why a run did not succeed. `failed`: the capability ran and did not finish; `unavailable`: it could not
 * run (no executor or credential); `interrupted`: its executor vanished; `expired`: it asked its caller
 * for an answer that did not come in time. `reason` is the capability's own, namespaced detail.
 */
export const RUN_ERROR_CODES = ['failed', 'unavailable', 'interrupted', 'expired'] as const;
export type TRunErrorCode = (typeof RUN_ERROR_CODES)[number];
export interface IRunError {
  code: TRunErrorCode;
  message: string;
  reason?: string;
}

/** Who a request signs in as, and what sign-in this server offers. */
export interface ISessionView {
  signedIn: boolean;
  principal: 'anonymous' | 'operator' | 'project' | 'account';
  /** The signed-in account, for an account session. */
  account?: IAccountView;
  /** Whether browser sign-in is offered, and whether anyone may sign up. */
  signIn: boolean;
  signUp: boolean;
  /** Whether a forgotten password can be recovered here, by a link mailed to the address. */
  recovery: boolean;
  /**
   * Answers a sign-up where mail proves the address: a mail may be on its way, whether or not the
   * address already had an account, so the answer says nothing about which.
   */
  confirmationSent?: boolean;
}

/**
 * The stored values the deployment keyring sealed: the key that seals, and how many values each key
 * sealed. A key may leave the keyring once it seals none.
 */
export interface IKeyringView {
  sealingKey: string;
  byKey: Record<string, number>;
  /** After a reseal: how many values it moved to the sealing key. */
  resealed?: number;
}

/**
 * The directory sealed with the deployment keyring: accounts, projects with their keys, connections and
 * webhook. It opens only on a data host holding the same keyring, and `counts` says what it holds.
 */
export interface IBackupView {
  format: string;
  counts: {
    accounts: number;
    projects: number;
    keys: number;
    connections: number;
    webhooks: number;
  };
  sealed: string;
}

/** How large a backup would be, and the most one may be, in bytes. */
export interface IBackupSizeView {
  bytes: number;
  limit: number;
}

/** What a run consumed. `units` is the one number metered; `detail` is the capability's own breakdown. */
export interface IUsage {
  units: number;
  detail: Record<string, number>;
  /**
   * `reported` when the executor could say, `unknown` when it could not of all or a part, which `units`
   * then leaves out or holds as an estimate the capability names in `detail`.
   */
  status: 'reported' | 'unknown';
}

export type TResourceMeter = (usage: IUsage) => IResourceMeasure[];

/** What a waiting run asks of its caller. Answer it by `id`; an answer to an older action is refused. */
export interface IRunAction<TRequest = unknown> {
  id: string;
  /** The capability's own request, such as the tool calls an agent made. */
  request: TRequest;
  /** After this instant the run fails as `expired`. */
  expiresAt: string;
}

/** The caller's answer to a run's current action, in the shape the capability asks for. */
export interface IAnswerRunBody {
  actionId: string;
  answer: unknown;
}

export interface IRunView<TResult = unknown> {
  id: string;
  projectId: string;
  capability: string;
  status: TRunStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  result?: TResult;
  error?: IRunError;
  /** Everything consumed so far, across every segment of the run. */
  usage?: IUsage;
  /** The public record of the work so far, in order, as the capability reports it while it runs. */
  steps?: unknown[];
  /** Present while the run is `requires_action`. */
  action?: IRunAction;
  previousRunId?: string;
  endUserId?: string;
}

/**
 * What deleting runs did: one, or those of an end user. Nothing to delete is no failure, so a repeat
 * after a lost answer looks like one.
 */
export interface IRunDeletionView {
  /** Gone now. */
  deleted: number;
  /** Still working: asked to stop, and deleted when their segment ends. */
  stopping: number;
  /** There were more than one call handles: call again. */
  more: boolean;
}

/** An atomic fence on one id, so a submission still in flight cannot recreate a deleted run. */
export type IRetireRunBody =
  { submission: ISubmitRunBody } | { legacy: { capability: string; endUserId: string } };

export interface IRetireRunView {
  /** The run was present when the fence was written or checked. */
  present: boolean;
}

export interface IRunPage<TResult = unknown> {
  runs: IRunView<TResult>[];
  /** Pass as `before` to read older runs; absent on the last page. */
  next?: string;
}

export const REMOTE_BROWSER_NETWORKS = ['application', 'origin', 'web'] as const;
export type TRemoteBrowserNetwork = (typeof REMOTE_BROWSER_NETWORKS)[number];

export interface IProjectView {
  id: string;
  name: string;
  status: TProjectStatus;
  limits: ILimits;
  /** Applies to new private tabs opened by participating apps. Absent means application default. */
  remoteBrowserNetwork?: TRemoteBrowserNetwork;
  /** Read-only host allocation. The stored limits remain the defaults an operator can edit. */
  readonly effectiveLimits?: ILimits;
  createdAt: string;
  /** The account that owns it; absent for a project an operator created for no one. */
  ownerId?: string;
}

export type TAccountRole = 'member' | 'admin';

/** An account as callers see it; its password never leaves the data host. */
export interface IAccountView {
  id: string;
  email: string;
  role: TAccountRole;
  /**
   * `unconfirmed`: signed up but the address is not proven yet; such an account never gets a session.
   * `disabled`: refused everywhere.
   */
  status: 'active' | 'unconfirmed' | 'disabled';
  createdAt: string;
}

/**
 * Whether an address may have an account here, after an operator disabled or enabled it; `account` is
 * the one it has, absent when it has none.
 */
export interface IAccountStanding {
  disabled: boolean;
  account?: IAccountView;
  /** What disabling did, in words, when there was no account to stop. */
  message?: string;
}

export interface IKeyView {
  id: string;
  projectId: string;
  label: string;
  prefix: string;
  createdAt: string;
  revokedAt?: string;
}

/** The secret appears once, in the response that creates the key. */
export interface IIssuedKey extends IKeyView {
  secret: string;
}

export interface IUsageView {
  projectId: string;
  day: string;
  dailyUnitLimit: number;
  /** Present for a separate host allocation. Its starts and units are isolated from the shared pool. */
  maxConcurrentRuns?: number;
  dailyRunLimit?: number;
  admitted?: Record<string, { units: number; runs: number }>;
  /** Per capability: units are only comparable within one capability. */
  capabilities: Record<string, { units: number; runs: number }>;
  /**
   * For a project an account owns: what that account used today over all its projects. A run is refused
   * once this reaches its limits, whatever the project itself has left.
   */
  account?: {
    /** Of each capability; absent where the deployment sets none. */
    dailyUnitLimit?: number;
    /** Runs started, over every capability; absent where the deployment sets none. */
    dailyRunLimit?: number;
    /** `runs` counts the runs started, whatever became of them. */
    capabilities: Record<string, { units: number; runs: number }>;
  };
  /**
   * For a project an account owns: the capabilities whose free capacity, shared by every account, is used
   * up, so no member's run of them is admitted until 00:00 UTC. It says nothing of who used it.
   */
  sharedUsedUp?: string[];
}

export interface ICapabilityView {
  id: string;
  /** What one unit of this capability's usage is, such as `token`. */
  unit: string;
  /** Whether an executor that can run it is configured now. */
  available: boolean;
  /** The capability's own description; `example`, when present, is a valid request. */
  detail: Record<string, unknown>;
  /** Project discovery only. A capability that omits this field makes no access claim. */
  access?: Record<string, unknown>;
}

export interface ICapabilitiesView {
  contract: typeof CONTRACT_VERSION;
  capabilities: ICapabilityView[];
  /** The kinds of connection a project can define here, described so a generic form can collect them. */
  connectionKinds: IConnectionKindView[];
}

/**
 * A named project configuration such as a tool server or agent profile. Credentials, when present,
 * are written but never read back. Only their names are shown.
 */
export interface IConnectionView {
  name: string;
  kind: string;
  config: Record<string, unknown>;
  secretNames: string[];
  /**
   * For a connection whose secrets come from a person signing in: whether that has happened, or whether
   * the service asks for more consent than was given, or whether a run is finishing it.
   */
  signIn?: 'needed' | 'signed_in' | 'more_consent' | 'finishing';
  /** A note a run left for the people who manage the connection. */
  attention?: { reason: string; detail?: string };
  createdAt: string;
  updatedAt: string;
}

/** Creating or replacing a connection. Hosts may require deletion before a change of kind. */
export interface IPutConnectionBody {
  kind: string;
  config: Record<string, unknown>;
  secrets?: Record<string, string>;
}

/**
 * Where a project's run events are posted. Each delivery is a POST of `{ projectId, events }` signed in
 * the `robota-signature` header as `t=<unix seconds>,v1=<base64url HMAC-SHA-256 of "<t>.<body>">` with the
 * webhook's secret; events arrive at least once and in order, so a receiver keeps the last `seq` it saw.
 */
export interface IWebhookView {
  url: string;
  /** The event types posted; by default `run.waiting` and `run.finished`. */
  events: string[];
  /** Consecutive failed deliveries; while above zero the next one waits until `nextAttemptAt`. */
  failures: number;
  nextAttemptAt?: string;
  lastError?: string;
  lastDeliveredAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** Creating or changing a project's webhook. A new webhook, or `rotateSecret`, issues a new secret. */
export interface IPutWebhookBody {
  url: string;
  events?: string[];
  rotateSecret?: boolean;
}

/** The webhook after a change; `secret` is present only when one was issued, and is never shown again. */
export interface IPutWebhookResult extends IWebhookView {
  secret?: string;
}

/** One field of a connection kind's public config, as a form shows it. */
export interface IConnectionField {
  key: string;
  label: string;
  type: 'text' | 'url' | 'list' | 'boolean' | 'choice';
  required?: boolean;
  help?: string;
  choices?: string[];
  /** Only an operator-owned project can enable this switch. */
  operatorOnly?: boolean;
  /** Only projects owned by an account can enable this switch. */
  memberOnly?: boolean;
  /** Member consent switch for these settings. A selection alone cannot grant permission. */
  memberConsentFor?: string[];
}

/** Owner consent records belong only to projects with an account owner. */
export const isMemberField = (field: IConnectionField): boolean =>
  field.memberOnly === true || field.memberConsentFor !== undefined;

export interface IConnectionKindView {
  kind: string;
  title: string;
  description: string;
  fields: IConnectionField[];
  /** What the secrets are, such as request headers, and an example name for one. */
  secrets: { label: string; help: string; example: string; enabled?: boolean };
}

/** One entry of the append-only run event log a deployment exports for billing or analytics. */
export interface IRunEvent {
  seq: number;
  at: string;
  /** `run.waiting`: it asked its caller for an answer; `run.answered`: the answer came and it is queued again. */
  type: 'run.admitted' | 'run.started' | 'run.waiting' | 'run.answered' | 'run.finished';
  projectId: string;
  runId: string;
  capability: string;
  status: TRunStatus;
  /** On `run.finished`: what the whole run consumed, recorded exactly once. */
  usage?: IUsage;
}

export interface IEventPage {
  events: IRunEvent[];
  /** Pass as `after` to read on; equals the input when nothing is new. */
  next: number;
}

export * from './routes.js';
