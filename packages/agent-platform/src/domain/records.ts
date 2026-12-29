import type {
  IAccountView,
  IProjectView,
  IRunAction,
  IRunError,
  IUsage,
  TRunStatus,
} from '../contracts/index.js';

/** The version of the stored record shapes; a store refuses data written by a newer version. */
export const RECORD_SCHEMA_VERSION = 1;

/** A project is exactly what the contract shows of it. */
export type IProject = IProjectView;

/** An account as stored: the view plus its password hash and the version that ends its sessions. */
export interface IAccount extends IAccountView {
  /** Absent while the address is unconfirmed: the owner chooses it from the mailed link. */
  password?: { hash: string; salt: string; iterations: number };
  /**
   * Raised to end every session at once (a password change), and every mailed link: a link names the
   * version it was issued for, so using it or replacing the password kills it.
   */
  sessionVersion: number;
  /**
   * Mails claimed for this address, so one cannot be used to flood an inbox. Private to the store: it
   * appears in no view and no account state.
   */
  mailClaims?: { last: string; day: string; count: number; noticeDay?: string };
  /** The projects disabling this account suspended, which enabling it resumes. As private as the claims. */
  stoppedProjects?: string[];
}

export interface IApiKey {
  id: string;
  projectId: string;
  label: string;
  /** SHA-256 hex of the secret; the secret itself is never stored. */
  digest: string;
  prefix: string;
  createdAt: string;
  revokedAt?: string;
}

export interface IRunRef {
  /** Assigned by the host at admission. Never read from a submission. */
  reserved?: true;
  projectId: string;
  runId: string;
}

export interface IRun {
  /** Route every segment and redispatch through the original execution pool. */
  reserved?: true;
  /** Units held for the current running segment, released at the end of the segment. */
  reservedAllowance?: number;
  id: string;
  projectId: string;
  capability: string;
  status: TRunStatus;
  /** Kept only until the run ends: it is what a segment starts from, and nothing reads it afterwards. */
  request?: unknown;
  /** Digest of the normalized request; the same id with another request is a conflict. */
  requestDigest: string;
  /** Stable digest of the submitted body, retained for retirement after normalization rules change. */
  submissionIdentity?: string;
  createdAt: string;
  /** When it last entered `queued`: on admission, and again on each answer. */
  queuedAt: string;
  startedAt?: string;
  finishedAt?: string;
  result?: unknown;
  error?: IRunError;
  usage?: IUsage;
  cancelRequested?: boolean;
  /** Deleted instead of kept once it ends. */
  discard?: true;
  lease?: { owner: string; expiresAt: string };
  /**
   * While it runs: what this segment will have used once the step it is about to take is paid for, as
   * its executor noted it, counted when no executor is left to settle the segment.
   */
  spending?: IUsage;
  /** Public, appended while the run works. */
  steps?: unknown[];
  /** The UTF-8 size of `steps`, kept so their total bound is checked without rereading them. */
  stepBytes?: number;
  /** What the run asks its caller, while `requires_action`. */
  action?: IRunAction;
  /**
   * Private continuation the executor saved: where a waiting run resumes, or what a later run that names
   * this one as `previousRunId` starts from. It never leaves the data host except to the executor.
   */
  state?: unknown;
  /** The caller's answer to the last action, handed to the executor with `state` on the next segment. */
  answer?: unknown;
  previousRunId?: string;
  endUserId?: string;
}

/** A project's connection as stored: the view's fields with the secrets themselves. */
export interface IConnection {
  projectId: string;
  name: string;
  kind: string;
  config: Record<string, unknown>;
  /** The names of its secrets, which are shown; the values are only ever stored sealed. */
  secretNames: string[];
  /** The secrets sealed with the deployment's keyring and bound to this connection; absent with none. */
  sealedSecrets?: string;
  /**
   * A public note a run left for people, such as a service asking for more consent; an edit or a
   * sign-in clears it, a renewal keeps it.
   */
  attention?: IConnectionAttention;
  /** Held by the run renewing its secrets, so one renews at a time; it lapses at `until`. */
  renewal?: { holder: string; until: string };
  createdAt: string;
  updatedAt: string;
}

/** Why a connection needs a person, in the kind's words: `reason` a short code, `detail` its specifics. */
export interface IConnectionAttention {
  reason: string;
  detail?: string;
}

/**
 * A connection as everyone but its executor sees it: the secrets by name only. Only this shape leaves the
 * data host for a gateway, so a gateway never holds a credential, not even sealed.
 */
export type TConnectionSummary = Omit<IConnection, 'sealedSecrets' | 'renewal'>;

export function summarizeConnection({
  sealedSecrets,
  renewal,
  ...rest
}: IConnection): TConnectionSummary {
  return rest;
}

/** A connection as an executor receives it: everything, secrets included. */
export interface IConnectionSecret {
  name: string;
  kind: string;
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  /** When it last changed; saving refreshed secrets names it, so a newer change is not overwritten. */
  updatedAt: string;
}

/**
 * A connection's next `updatedAt`: now, but always after the last one, so two writes in one millisecond
 * still differ and a save that names the version it read cannot overwrite a newer one.
 */
export function nextConnectionUpdate(now: string, previous?: string): string {
  if (previous === undefined || now > previous) return now;
  return new Date(Date.parse(previous) + 1).toISOString();
}

/** What a sealed connection secret is bound to, so a sealed value copied onto another record does not open. */
export const connectionBinding = (projectId: string, name: string): string =>
  `connection:${projectId}/${name}`;

/** The events a webhook delivers unless it names others: a run that waits for its caller, and a run that ended. */
export const DEFAULT_WEBHOOK_EVENTS = ['run.waiting', 'run.finished'] as const;

/**
 * Where a project's run events are posted. The signing secret is stored sealed, like connection secrets;
 * `after` is the last event sequence the receiver acknowledged, so delivery resumes there.
 */
export interface IWebhook {
  projectId: string;
  url: string;
  events: string[];
  sealedSecret: string;
  after: number;
  /** Consecutive failed deliveries; the next one waits longer each time. */
  failures: number;
  nextAttemptAt?: string;
  lastError?: string;
  lastDeliveredAt?: string;
  createdAt: string;
  /** When the address or the secret last changed; a delivery made before that is not counted. */
  updatedAt: string;
}

/** A webhook as callers see it: no secret, no cursor. */
export type TWebhookSummary = Omit<IWebhook, 'sealedSecret' | 'after'>;

/** What a sealed webhook secret is bound to. */
export const webhookBinding = (projectId: string): string => `webhook:${projectId}`;

/**
 * The day-usage key under which an owner's usage across all their projects is kept, from the mark of
 * their mailbox (see `accountDayKey`). Project ids never start with `account:`, so the rows cannot
 * collide; they hold that mark and numbers, outlive the projects and the account for two days, and
 * appear in no listing or backup.
 */
export const accountUsageKey = (mark: string): string => `${ACCOUNT_USAGE_PREFIX}${mark}`;
export const ACCOUNT_USAGE_PREFIX = 'account:';
/** The first key after every account's, so a store reads their rows as one range. */
export const ACCOUNT_USAGE_END = 'account;';

/** Separate daily counters so reserved work never consumes anyone's shared allowance. */
export const RESERVATION_PREFIX = 'reserved:';
export const RESERVATION_END = 'reserved;';
export const reservationDayKey = (key: string): string => RESERVATION_PREFIX + key;

/** One capability's totals for one project on one UTC day. */
export interface IDayTotals {
  units: number;
  /** On a project, the runs that finished; on an account, the runs its projects were admitted. */
  runs: number;
}
