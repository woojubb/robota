/**
 * The versioned HTTP contract of the hosted server. Every layer above shares these schemas, and a
 * client needs nothing else: routes, bodies, limits and error codes are all declared here.
 */
import { z } from 'zod';

export const CONTRACT_VERSION = 'v1';

export const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export const PROJECT_ID_PATTERN = /^p_[a-z0-9]{12,32}$/;
export const KEY_ID_PATTERN = /^k_[a-z0-9]{12,32}$/;
export const API_KEY_PREFIX = 'rk_';

export const MAX_INPUT_CHARS = 32_768;
export const MAX_INSTRUCTIONS_CHARS = 8_192;
export const MAX_OUTPUT_TOKENS = 4_096;

export const ERROR_CODES = [
  'invalid_request',
  'unauthenticated',
  'forbidden',
  'not_found',
  'run_conflict',
  'quota_exceeded',
  'project_suspended',
  'model_not_allowed',
  'provider_unavailable',
  'payload_too_large',
  'internal',
] as const;
export type TErrorCode = (typeof ERROR_CODES)[number];

export const errorBodySchema = z.object({
  error: z.object({ code: z.enum(ERROR_CODES), message: z.string() }),
});
export type IErrorBody = z.infer<typeof errorBodySchema>;

export const limitsSchema = z
  .object({
    maxConcurrentRuns: z.number().int().min(1).max(64),
    dailyTokenLimit: z.number().int().min(1).max(1_000_000_000),
  })
  .strict();
export type ILimits = z.infer<typeof limitsSchema>;

export const DEFAULT_LIMITS: ILimits = { maxConcurrentRuns: 2, dailyTokenLimit: 200_000 };

export const createProjectBodySchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    limits: limitsSchema.partial().optional(),
  })
  .strict();
export type ICreateProjectBody = z.infer<typeof createProjectBodySchema>;

export const updateLimitsBodySchema = limitsSchema.partial().strict();

export const issueKeyBodySchema = z.object({ label: z.string().trim().min(1).max(80) }).strict();

export const createRunBodySchema = z
  .object({
    input: z.string().min(1).max(MAX_INPUT_CHARS),
    instructions: z.string().min(1).max(MAX_INSTRUCTIONS_CHARS).optional(),
    model: z.string().min(1).max(120).optional(),
    maxOutputTokens: z.number().int().min(1).max(MAX_OUTPUT_TOKENS).optional(),
  })
  .strict();
export type ICreateRunBody = z.infer<typeof createRunBodySchema>;

export const RUN_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export type TRunStatus = (typeof RUN_STATUSES)[number];
export const TERMINAL_RUN_STATUSES: readonly TRunStatus[] = ['succeeded', 'failed', 'cancelled'];

/** Token counts are `reported` when the provider gave them and `unknown` when it did not. */
export interface IRunUsage {
  promptTokens: number;
  completionTokens: number;
  status: 'reported' | 'unknown';
}

export interface IRunView {
  id: string;
  projectId: string;
  status: TRunStatus;
  model: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  output?: string;
  error?: { code: string; message: string };
  usage?: IRunUsage;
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
  promptTokens: number;
  completionTokens: number;
  runs: number;
  dailyTokenLimit: number;
}

export interface ICapabilities {
  contract: typeof CONTRACT_VERSION;
  models: string[];
  defaultModel: string;
  maxInputChars: number;
  maxInstructionsChars: number;
  maxOutputTokens: number;
}

export const ROUTES = {
  health: '/healthz',
  ready: '/readyz',
  capabilities: '/v1/capabilities',
  projects: '/v1/projects',
  project: (id: string) => `/v1/projects/${id}`,
  projectLimits: (id: string) => `/v1/projects/${id}/limits`,
  projectKeys: (id: string) => `/v1/projects/${id}/keys`,
  projectKey: (id: string, keyId: string) => `/v1/projects/${id}/keys/${keyId}`,
  projectUsage: (id: string) => `/v1/projects/${id}/usage`,
  projectRuns: (id: string) => `/v1/projects/${id}/runs`,
  usage: '/v1/usage',
  run: (id: string) => `/v1/runs/${id}`,
  runCancel: (id: string) => `/v1/runs/${id}/cancel`,
} as const;
