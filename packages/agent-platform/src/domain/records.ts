import type {
  IAccountView,
  IProjectView,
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
  password: { hash: string; salt: string; iterations: number };
  /** Raised to end every session at once (a password change). */
  sessionVersion: number;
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
  projectId: string;
  runId: string;
}

export interface IRun {
  id: string;
  projectId: string;
  capability: string;
  status: TRunStatus;
  request: unknown;
  /** Digest of the normalized request; the same id with another request is a conflict. */
  requestDigest: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  result?: unknown;
  error?: IRunError;
  usage?: IUsage;
  cancelRequested?: boolean;
  lease?: { owner: string; expiresAt: string };
}

/** One capability's totals for one project on one UTC day. */
export interface IDayTotals {
  units: number;
  runs: number;
}
