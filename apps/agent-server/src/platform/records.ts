import type { ILimits, IRunUsage, TRunStatus } from '../contracts/index.js';

export interface IProjectRecord {
  id: string;
  name: string;
  status: 'active' | 'suspended';
  limits: ILimits;
  createdAt: string;
}

export interface IKeyRecord {
  id: string;
  projectId: string;
  label: string;
  /** SHA-256 hex of the secret; the secret itself is never stored. */
  digest: string;
  prefix: string;
  createdAt: string;
  revokedAt?: string;
}

export interface IRunRecord {
  id: string;
  projectId: string;
  status: TRunStatus;
  input: string;
  instructions?: string;
  model: string;
  maxOutputTokens?: number;
  /** Digest of the admitted body; the same id with another body is a conflict. */
  requestDigest: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  output?: string;
  error?: { code: string; message: string };
  usage?: IRunUsage;
  cancelRequested?: boolean;
  lease?: { owner: string; expiresAt: string };
}

export interface IRunRef {
  projectId: string;
  runId: string;
}

export interface IUsageTotals {
  promptTokens: number;
  completionTokens: number;
  runs: number;
}

export interface IAdmission {
  maxConcurrentRuns: number;
  dailyTokenLimit: number;
  /** UTC day, `YYYY-MM-DD`. Usage of other days does not count against the daily limit. */
  day: string;
}

export type TAdmitOutcome =
  | { outcome: 'created' | 'existing'; run: IRunRecord }
  | { outcome: 'conflict' }
  | { outcome: 'quota_exceeded'; reason: 'concurrency' | 'daily_tokens' };

export interface ISettlement {
  status: Extract<TRunStatus, 'succeeded' | 'failed' | 'cancelled'>;
  finishedAt: string;
  output?: string;
  error?: { code: string; message: string };
  usage?: IRunUsage;
}
