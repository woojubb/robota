/**
 * The versioned wire contract. Gateways, clients and consoles share it, and a caller needs nothing
 * else: routes, bodies, views and error codes are all declared here.
 */
import { ERROR_CODES, type TErrorCode } from '../kernel/errors.js';

export { ERROR_CODES, type TErrorCode };
export const CONTRACT_VERSION = 'v1';

export const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
/** Project and key ids are opaque to callers; a deployment may choose its own format. */
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export interface IErrorBody {
  error: { code: TErrorCode; message: string };
}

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
}

/** What a run consumed. `units` is the one number metered; `detail` is the capability's own breakdown. */
export interface IUsage {
  units: number;
  detail: Record<string, number>;
  /** `reported` when the executor could say, `unknown` when it could not. */
  status: 'reported' | 'unknown';
}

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
}

export interface IRunPage<TResult = unknown> {
  runs: IRunView<TResult>[];
  /** Pass as `before` to read older runs; absent on the last page. */
  next?: string;
}

export interface IProjectView {
  id: string;
  name: string;
  status: TProjectStatus;
  limits: ILimits;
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
  status: 'active' | 'disabled';
  createdAt: string;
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
  /** Per capability: units are only comparable within one capability. */
  capabilities: Record<string, { units: number; runs: number }>;
}

export interface ICapabilityView {
  id: string;
  /** What one unit of this capability's usage is, such as `token`. */
  unit: string;
  /** Whether an executor that can run it is configured now. */
  available: boolean;
  /** The capability's own description; `example`, when present, is a valid request. */
  detail: Record<string, unknown>;
}

export interface ICapabilitiesView {
  contract: typeof CONTRACT_VERSION;
  capabilities: ICapabilityView[];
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
