import type { ILimits, IUsage, TRunStatus } from '../contracts/index.js';

export interface IProject {
  id: string;
  name: string;
  status: 'active' | 'suspended';
  limits: ILimits;
  createdAt: string;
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
  error?: { code: string; message: string };
  usage?: IUsage;
  cancelRequested?: boolean;
  lease?: { owner: string; expiresAt: string };
}

export interface IDayTotals {
  units: number;
  runs: number;
}
