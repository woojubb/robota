/**
 * The versioned wire contract. The gateway, the client and the console share it, and a caller needs
 * nothing else: routes, bodies, limits and error codes are all declared here.
 */
import { ERROR_CODES, type TErrorCode } from '../kernel/errors.js';

export { ERROR_CODES, type TErrorCode };
export const CONTRACT_VERSION = 'v1';

export const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export const PROJECT_ID_PATTERN = /^p_[a-z0-9]{12,32}$/;
export const KEY_ID_PATTERN = /^k_[a-z0-9]{12,32}$/;

export interface IErrorBody {
  error: { code: TErrorCode; message: string };
}

// Limits: what a project may spend. A "unit" is whatever its capability meters (tokens for agent.turn).
export interface ILimits {
  maxConcurrentRuns: number;
  dailyUnitLimit: number;
}
export const DEFAULT_LIMITS: ILimits = { maxConcurrentRuns: 2, dailyUnitLimit: 200_000 };

/** Submitting a run: a capability id and that capability's own request, validated by the capability. */
export interface ISubmitRunBody {
  capability: string;
  request: unknown;
}

export const RUN_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export type TRunStatus = (typeof RUN_STATUSES)[number];
export const TERMINAL_RUN_STATUSES: readonly TRunStatus[] = ['succeeded', 'failed', 'cancelled'];

/** What a run consumed. `units` is the one number the platform meters; `detail` is the capability's own breakdown. */
export interface IUsage {
  units: number;
  detail: Record<string, number>;
  /** `reported` when the provider gave the numbers, `unknown` when it did not. */
  status: 'reported' | 'unknown';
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
  error?: { code: string; message: string };
  usage?: IUsage;
}

export interface IProjectView {
  id: string;
  name: string;
  status: 'active' | 'suspended';
  limits: ILimits;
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
  units: number;
  runs: number;
  dailyUnitLimit: number;
}

export interface ICapabilityView {
  id: string;
  /** Whether an executor that can run it is configured now. */
  available: boolean;
  /** The capability's own description; `example` is a valid request a console can offer. */
  [detail: string]: unknown;
}

export interface ICapabilitiesView {
  contract: typeof CONTRACT_VERSION;
  capabilities: ICapabilityView[];
}

export * from './routes.js';
