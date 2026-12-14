/**
 * The member contracts a background-task state is built from: the literal
 * unions it selects from, its error, its result (with token usage), and its schedule.
 *
 * They live beside the state decoder rather than inside it because the task EVENT union carries the
 * same members, and one decoder per contract is the property this codec exists to establish.
 */

import { addIssue, atKey, setOptional } from './decode-outcome.js';
import {
  decodeBackgroundPrimitive,
  decodeArray,
  decodeBoolean,
  decodeDeclaredObject,
  decodeInteger,
  decodeLiteral,
  decodeOpenMap,
  decodeOptional,
  decodeString,
} from './scalars.js';

import type { TDecodeIssues } from './decode-outcome.js';
import type { IModelCallTotals, ITokenUsage, TCostTotal } from '@robota-sdk/agent-core';
import type {
  IAgentBackgroundTaskResult,
  IBackgroundTaskDeniedToolCalls,
  IBackgroundTaskError,
  IBackgroundTaskResult,
  IBackgroundTaskSchedule,
  IProcessBackgroundTaskResult,
  IScheduledBackgroundTaskResult,
  IToolInvocationBackgroundTaskResult,
  TBackgroundPrimitive,
  TBackgroundTaskErrorCategory,
  TBackgroundTaskIsolation,
  TBackgroundTaskKind,
  TBackgroundTaskMode,
  TBackgroundTaskPermissionDenialReason,
  TBackgroundTaskStatus,
  TBackgroundTaskTimeoutReason,
} from '@robota-sdk/agent-interface/execution';

export const TASK_KINDS = [
  'agent',
  'process',
  'scheduled',
  // Contained.
  'tool-invocation',
] as const satisfies readonly TBackgroundTaskKind[];
export const TASK_MODES = [
  'foreground',
  'background',
] as const satisfies readonly TBackgroundTaskMode[];
export const TASK_ISOLATIONS = [
  'none',
  'worktree',
] as const satisfies readonly TBackgroundTaskIsolation[];
export const TASK_STATUSES = [
  'queued',
  'running',
  'waiting_permission',
  'sleeping',
  'paused',
  'completed',
  'failed',
  'cancelled',
] as const satisfies readonly TBackgroundTaskStatus[];
export const TASK_TIMEOUT_REASONS = [
  'idle',
  'max_runtime',
  'output_limit',
  'repetition',
  'stale_worker',
] as const satisfies readonly TBackgroundTaskTimeoutReason[];
const TASK_ERROR_CATEGORIES = [
  'validation',
  'capacity',
  'permission',
  'timeout',
  'runner',
  'crash',
  'provider',
  'process',
] as const satisfies readonly TBackgroundTaskErrorCategory[];
/** Mirrors the SSOT `TBackgroundTaskPermissionDenialReason` (`agent-interface/execution`). */
const TASK_PERMISSION_DENIAL_REASONS = [
  'denied-by-person',
  'no-approver',
  'approver-error',
  'cancelled',
] as const satisfies readonly TBackgroundTaskPermissionDenialReason[];

export function decodePrimitiveMap(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): Record<string, TBackgroundPrimitive> | undefined {
  return decodeOpenMap(value, path, issues, decodeBackgroundPrimitive);
}

function decodeStringMap(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): Record<string, string> | undefined {
  return decodeOpenMap(value, path, issues, decodeString);
}

export function decodeBackgroundTaskError(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): IBackgroundTaskError | undefined {
  const raw = decodeDeclaredObject(value, path, issues, ['category', 'message', 'recoverable']);
  if (raw === undefined) return undefined;
  const category = decodeLiteral(
    raw['category'],
    TASK_ERROR_CATEGORIES,
    atKey(path, 'category'),
    issues,
  );
  const message = decodeString(raw['message'], atKey(path, 'message'), issues);
  const recoverable = decodeBoolean(raw['recoverable'], atKey(path, 'recoverable'), issues);
  if (category === undefined || message === undefined || recoverable === undefined)
    return undefined;
  return { category, message, recoverable };
}

function decodeTokenUsage(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): ITokenUsage | undefined {
  const raw = decodeDeclaredObject(value, path, issues, [
    'promptTokens',
    'completionTokens',
    'totalTokens',
  ]);
  if (raw === undefined) return undefined;
  const promptTokens = decodeInteger(raw['promptTokens'], atKey(path, 'promptTokens'), issues);
  const completionTokens = decodeInteger(
    raw['completionTokens'],
    atKey(path, 'completionTokens'),
    issues,
  );
  const totalTokens = decodeInteger(raw['totalTokens'], atKey(path, 'totalTokens'), issues);
  if (promptTokens === undefined || completionTokens === undefined || totalTokens === undefined) {
    return undefined;
  }
  return { promptTokens, completionTokens, totalTokens };
}

function decodeCostTotal(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): TCostTotal | undefined {
  const raw = decodeDeclaredObject(value, path, issues, ['status', 'amountMicroUsd', 'unpriced']);
  if (raw === undefined) return undefined;
  const status = decodeLiteral(
    raw['status'],
    ['billed', 'estimated', 'unknown'] as const,
    atKey(path, 'status'),
    issues,
  );
  const unpriced = decodeOptional(raw['unpriced'], atKey(path, 'unpriced'), issues, decodeInteger);
  if (status === undefined) return undefined;
  if (status === 'unknown') return { status, ...(unpriced !== undefined && { unpriced }) };
  const amountMicroUsd = decodeInteger(
    raw['amountMicroUsd'],
    atKey(path, 'amountMicroUsd'),
    issues,
  );
  if (amountMicroUsd === undefined) return undefined;
  return { status, amountMicroUsd, ...(unpriced !== undefined && { unpriced }) };
}

const MODEL_TOTALS_COUNTS = [
  'calls',
  'usageUnknown',
  'promptTokens',
  'completionTokens',
  'totalTokens',
] as const;

function decodeModelCallTotals(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): IModelCallTotals | undefined {
  const raw = decodeDeclaredObject(value, path, issues, [
    'providerId',
    'modelId',
    ...MODEL_TOTALS_COUNTS,
    'cacheReadTokens',
    'cacheWriteTokens',
    'cost',
  ]);
  if (raw === undefined) return undefined;
  const providerId = decodeString(raw['providerId'], atKey(path, 'providerId'), issues);
  const modelId = decodeString(raw['modelId'], atKey(path, 'modelId'), issues);
  const counts = MODEL_TOTALS_COUNTS.map((key) =>
    decodeInteger(raw[key], atKey(path, key), issues),
  );
  const cacheReadTokens = decodeOptional(
    raw['cacheReadTokens'],
    atKey(path, 'cacheReadTokens'),
    issues,
    decodeInteger,
  );
  const cacheWriteTokens = decodeOptional(
    raw['cacheWriteTokens'],
    atKey(path, 'cacheWriteTokens'),
    issues,
    decodeInteger,
  );
  const cost = decodeCostTotal(raw['cost'], atKey(path, 'cost'), issues);
  const [calls, usageUnknown, promptTokens, completionTokens, totalTokens] = counts;
  if (
    providerId === undefined ||
    modelId === undefined ||
    calls === undefined ||
    usageUnknown === undefined ||
    promptTokens === undefined ||
    completionTokens === undefined ||
    totalTokens === undefined ||
    cost === undefined
  ) {
    return undefined;
  }
  return {
    providerId,
    modelId,
    calls,
    usageUnknown,
    promptTokens,
    completionTokens,
    totalTokens,
    ...(cacheReadTokens !== undefined && { cacheReadTokens }),
    ...(cacheWriteTokens !== undefined && { cacheWriteTokens }),
    cost,
  };
}

/**
 * How many of a task's tool calls were refused, and why. Every reason key is
 * required — `child-process-subagent-runner-result.ts` always serializes the full count map, zeros
 * included, so a persisted `deniedToolCalls` missing one is drift, not an author's choice to omit it.
 */
function decodeDeniedToolCalls(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): IBackgroundTaskDeniedToolCalls | undefined {
  const raw = decodeDeclaredObject(value, path, issues, ['total', 'byReason']);
  if (raw === undefined) return undefined;
  const total = decodeInteger(raw['total'], atKey(path, 'total'), issues);
  const byReasonPath = atKey(path, 'byReason');
  const byReasonRaw = decodeDeclaredObject(
    raw['byReason'],
    byReasonPath,
    issues,
    TASK_PERMISSION_DENIAL_REASONS,
  );
  if (total === undefined || byReasonRaw === undefined) return undefined;
  const byReason = {} as Record<TBackgroundTaskPermissionDenialReason, number>;
  let byReasonOk = true;
  for (const reason of TASK_PERMISSION_DENIAL_REASONS) {
    const count = decodeInteger(byReasonRaw[reason], atKey(byReasonPath, reason), issues);
    if (count === undefined) {
      byReasonOk = false;
      continue;
    }
    byReason[reason] = count;
  }
  if (!byReasonOk) return undefined;
  return { total, byReason };
}

export function decodeBackgroundTaskResult(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): IBackgroundTaskResult | undefined {
  const raw = decodeDeclaredObject(value, path, issues, [
    'taskId',
    'kind',
    'output',
    'exitCode',
    'signalCode',
    'metadata',
    'usage',
    'spendByModel',
    'deniedToolCalls',
  ]);
  if (raw === undefined) return undefined;
  const taskId = decodeString(raw['taskId'], atKey(path, 'taskId'), issues);
  const kind = decodeLiteral(raw['kind'], TASK_KINDS, atKey(path, 'kind'), issues);
  const output = decodeString(raw['output'], atKey(path, 'output'), issues);
  if (taskId === undefined || kind === undefined || output === undefined) return undefined;
  const exitCode = decodeOptional(raw['exitCode'], atKey(path, 'exitCode'), issues, decodeInteger);
  const signalCode = decodeOptional(
    raw['signalCode'],
    atKey(path, 'signalCode'),
    issues,
    decodeString,
  );
  const metadata = decodeOptional(
    raw['metadata'],
    atKey(path, 'metadata'),
    issues,
    decodePrimitiveMap,
  );
  const usage = decodeOptional(raw['usage'], atKey(path, 'usage'), issues, decodeTokenUsage);
  const spendByModel = decodeOptional(
    raw['spendByModel'],
    atKey(path, 'spendByModel'),
    issues,
    (spend, spendPath, spendIssues) =>
      decodeArray(spend, spendPath, spendIssues, decodeModelCallTotals),
  );
  const deniedToolCalls = decodeOptional(
    raw['deniedToolCalls'],
    atKey(path, 'deniedToolCalls'),
    issues,
    decodeDeniedToolCalls,
  );
  // `exitCode`/`signalCode` are process-only and `usage`/`deniedToolCalls` are agent-only — a
  // persisted result carrying a field outside its own kind is corrupt, reported the same way the
  // taskId/kind identity check is: an issue at the offending field's own path, not a thrown
  // error. The switch below then builds only the fields that belong to the decoded `kind`, so a
  // foreign field never reaches the returned object even though it was read (and flagged) above.
  if (kind !== 'process' && exitCode !== undefined) {
    addIssue(issues, atKey(path, 'exitCode'), `must not be set for a '${kind}' result`);
  }
  if (kind !== 'process' && signalCode !== undefined) {
    addIssue(issues, atKey(path, 'signalCode'), `must not be set for a '${kind}' result`);
  }
  if (kind !== 'agent' && usage !== undefined) {
    addIssue(issues, atKey(path, 'usage'), `must not be set for a '${kind}' result`);
  }
  if (kind !== 'agent' && spendByModel !== undefined) {
    addIssue(issues, atKey(path, 'spendByModel'), `must not be set for a '${kind}' result`);
  }
  if (kind !== 'agent' && deniedToolCalls !== undefined) {
    addIssue(issues, atKey(path, 'deniedToolCalls'), `must not be set for a '${kind}' result`);
  }
  switch (kind) {
    case 'process': {
      const result: IProcessBackgroundTaskResult = { taskId, kind, output };
      setOptional(result, 'exitCode', exitCode);
      setOptional(result, 'signalCode', signalCode);
      setOptional(result, 'metadata', metadata);
      return result;
    }
    case 'agent': {
      const result: IAgentBackgroundTaskResult = { taskId, kind, output };
      setOptional(result, 'metadata', metadata);
      setOptional(result, 'usage', usage);
      setOptional(result, 'spendByModel', spendByModel);
      setOptional(result, 'deniedToolCalls', deniedToolCalls);
      return result;
    }
    case 'scheduled': {
      const result: IScheduledBackgroundTaskResult = { taskId, kind, output };
      setOptional(result, 'metadata', metadata);
      return result;
    }
    case 'tool-invocation': {
      const result: IToolInvocationBackgroundTaskResult = { taskId, kind, output };
      setOptional(result, 'metadata', metadata);
      return result;
    }
  }
}

export function decodeBackgroundTaskSchedule(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): IBackgroundTaskSchedule | undefined {
  const raw = decodeDeclaredObject(value, path, issues, [
    'cronExpression',
    'agentInstruction',
    'command',
    'shell',
    'env',
  ]);
  if (raw === undefined) return undefined;
  const cronExpression = decodeString(raw['cronExpression'], atKey(path, 'cronExpression'), issues);
  if (cronExpression === undefined) return undefined;
  const schedule: IBackgroundTaskSchedule = { cronExpression };
  for (const key of ['agentInstruction', 'command', 'shell'] as const) {
    setOptional(schedule, key, decodeOptional(raw[key], atKey(path, key), issues, decodeString));
  }
  setOptional(
    schedule,
    'env',
    decodeOptional(raw['env'], atKey(path, 'env'), issues, decodeStringMap),
  );
  return schedule;
}
