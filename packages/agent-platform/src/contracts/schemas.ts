/** Validation of wire bodies. Kept apart from the types so a browser caller does not bundle the validator. */
import { z } from 'zod';

import { readJson } from '../kernel/body.js';
import { RETIREMENT_ENVELOPE } from './internal.js';
import { DomainError } from '../kernel/errors.js';
import {
  MAX_BODY_BYTES,
  MAX_RESOURCE_DAYS,
  type IResourceEvent,
  type IResourceQuery,
  type ISupplyBudget,
  END_USER_ID_PATTERN,
  END_USER_ID_RULE,
  RUN_ID_PATTERN,
  RUN_ID_RULE,
  type IAnswerRunBody,
  type IBackupView,
  type ILimits,
  type IPutConnectionBody,
  type IPutWebhookBody,
  type ISubmitRunBody,
  type IRetireRunBody,
} from './index.js';

const budget = z
  .object({
    month: z.string().length(7),
    version: z.string().min(1).max(128),
    capUsdCents: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    recurring: z.boolean().optional(),
    projectId: z.string().min(1).max(256).optional(),
  })
  .strict();
export const parseSupplyBudget = (raw: unknown): ISupplyBudget => parse(budget, raw);

const limitShape = {
  maxConcurrentRuns: z.number().int().min(1).max(64),
  dailyUnitLimit: z.number().int().min(1).max(1_000_000_000),
};
/** A partial set of project limits, as the management API and the data host accept it. */
export const partialLimits = z.object(limitShape).partial().strict();
const createProject = z
  .object({ name: z.string().trim().min(1).max(80), limits: partialLimits.optional() })
  .strict();
const issueKey = z.object({ label: z.string().trim().min(1).max(80) }).strict();
/** A backup as an operator posts it back; its content is checked when the data host opens it. */
export const backupBody = z
  .object({
    format: z.string(),
    counts: z.object({
      accounts: z.number(),
      projects: z.number(),
      keys: z.number(),
      connections: z.number(),
      webhooks: z.number(),
    }),
    sealed: z.string(),
  })
  .strict();
const credentials = z
  .object({ email: z.string().trim().min(3).max(254), password: z.string().min(1).max(256) })
  .strict();
const changePassword = z
  .object({ current: z.string().min(1).max(256), next: z.string().min(1).max(256) })
  .strict();
const enroll = z.object({ email: z.string().trim().min(3).max(254) }).strict();
const recover = z.object({ email: z.string().trim().min(3).max(254) }).strict();
const tokenPassword = z
  .object({ token: z.string().min(1).max(512), password: z.string().min(1).max(256) })
  .strict();
const deleteAccount = z.object({ password: z.string().min(1).max(256) }).strict();
const setRole = z.object({ role: z.enum(['member', 'admin']) }).strict();
const nameAccount = z.object({ account: z.string().trim().min(1).max(254) }).strict();
const submitRun = z
  .object({
    capability: z.string().min(1).max(80),
    request: z.unknown(),
    previousRunId: z.string().regex(RUN_ID_PATTERN, RUN_ID_RULE).optional(),
    endUserId: z.string().regex(END_USER_ID_PATTERN, END_USER_ID_RULE).optional(),
  })
  .strict();
const retireRun = z.union([
  z
    .object({ submission: z.unknown() })
    .strict()
    .refine((value) => Object.hasOwn(value, 'submission')),
  z
    .object({
      legacy: z
        .object({
          capability: z.string().min(1).max(80),
          endUserId: z.string().regex(END_USER_ID_PATTERN, END_USER_ID_RULE),
        })
        .strict(),
    })
    .strict(),
]);
const putConnection = z
  .object({
    kind: z.string().min(1).max(40),
    config: z.record(z.string(), z.unknown()),
    secrets: z
      .record(z.string().min(1).max(64), z.string().max(8_192))
      .refine((value) => Object.keys(value).length <= 16, 'at most 16 secrets')
      .optional(),
  })
  .strict();
const putWebhook = z
  .object({
    url: z
      .string()
      .max(2_048)
      .refine(
        (value) => URL.canParse(value) && new URL(value).protocol === 'https:',
        'an https URL',
      ),
    events: z.array(z.string().min(1).max(40)).min(1).max(10).optional(),
    rotateSecret: z.boolean().optional(),
  })
  .strict();
const answerRun = z.object({ actionId: z.string().min(1).max(64), answer: z.unknown() }).strict();

const dimension = z.string().regex(/^[a-z][a-z0-9.@_-]{0,95}$/);
const resourceQuery = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    service: dimension.optional(),
    action: dimension.optional(),
  })
  .strict()
  .refine(
    ({ from, to }) =>
      from <= to && Date.parse(to) - Date.parse(from) < MAX_RESOURCE_DAYS * 86_400_000,
    { message: `Use an inclusive UTC range of 1 to ${MAX_RESOURCE_DAYS} days` },
  );
const resourceEvent = z
  .object({
    id: z.uuidv4().toLowerCase(),
    at: z.iso.datetime({ precision: 3 }),
    service: dimension,
    action: dimension,
    unit: dimension,
    outcome: dimension,
  })
  .strict();

export function parseResourceQuery(raw: unknown): IResourceQuery {
  const { from, to, service, action } = parse(resourceQuery, raw);
  return { from, to, ...(service ? { service } : {}), ...(action ? { action } : {}) };
}

export const parseResourceEvent = (raw: unknown): IResourceEvent => parse(resourceEvent, raw);

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  // The validator places an unknown field at the object it is in; what helps is the field itself.
  const unknown = issue?.code === 'unrecognized_keys' ? issue.keys[0] : undefined;
  const path = [...(issue?.path ?? []), ...(unknown !== undefined ? [unknown] : [])];
  throw new DomainError(
    'invalid_request',
    `${path.join('.') || 'body'}: ${unknown !== undefined ? 'unknown field' : (issue?.message ?? 'invalid')}`,
  );
}

export const parseCreateProject = (value: unknown): { name: string; limits?: Partial<ILimits> } =>
  parse(createProject, value);
export const parseLimits = (value: unknown): Partial<ILimits> => parse(partialLimits, value);
export const parseIssueKey = (value: unknown): { label: string } => parse(issueKey, value);
export const parseBackup = (value: unknown): IBackupView => parse(backupBody, value);
export const parseSubmitRun = (value: unknown): ISubmitRunBody =>
  parse(submitRun, value) as ISubmitRunBody;
export const parseRetireRun = (value: unknown): IRetireRunBody =>
  parse(retireRun, value) as IRetireRunBody;
/** Read a v1 ownership proof under the same byte budget as the original submission. */
export async function readRetireRun(
  req: Request,
  maxBodyBytes = MAX_BODY_BYTES,
): Promise<IRetireRunBody> {
  return parseRetireRun(await readJson(req, maxBodyBytes, RETIREMENT_ENVELOPE));
}
export const parsePutConnection = (value: unknown): IPutConnectionBody =>
  parse(putConnection, value) as IPutConnectionBody;
export const parsePutWebhook = (value: unknown): IPutWebhookBody =>
  parse(putWebhook, value) as IPutWebhookBody;
export const parseAnswerRun = (value: unknown): IAnswerRunBody =>
  parse(answerRun, value) as IAnswerRunBody;
export const parseCredentials = (value: unknown): { email: string; password: string } =>
  parse(credentials, value);
export const parseChangePassword = (value: unknown): { current: string; next: string } =>
  parse(changePassword, value);
export const parseSetRole = (value: unknown): { role: 'member' | 'admin' } => parse(setRole, value);
/** An account named by its id or its address. */
export const parseNameAccount = (value: unknown): { account: string } => parse(nameAccount, value);
export const parseEnroll = (value: unknown): { email: string } => parse(enroll, value);
export const parseRecover = (value: unknown): { email: string } => parse(recover, value);
export const parseTokenPassword = (value: unknown): { token: string; password: string } =>
  parse(tokenPassword, value);
export const parseDeleteAccount = (value: unknown): { password: string } =>
  parse(deleteAccount, value);
