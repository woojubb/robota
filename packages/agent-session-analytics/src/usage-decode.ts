/**
 * The only decoders of stored usage. A usage observation and a provider-call trace entry are read
 * here, through core's readers, and nowhere else: a value that does not decode is not read at all,
 * and the caller counts it as invalid. Nothing reads an older shape.
 */

import { readCallUsage, readCostTotal } from '@robota-sdk/agent-core';

import type {
  IProviderCallTraceEntry,
  IUsageModelShare,
  IUsageObservation,
  IUsageSnapshot,
  IUsageSource,
  TUsageCost,
} from '@robota-sdk/agent-interface/analytics';

type TRecord = Record<string, unknown>;

const SPAN_ID = /^[0-9a-f]{16}$/u;
const TRACE_ID = /^[0-9a-f]{32}$/u;

function isRecord(value: unknown): value is TRecord {
  return (
    typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)
  );
}

function isMetric(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** A string that names something; an empty one names nothing. */
function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * A stored cost as one part of a larger total. A malformed cost is unknown, and an unknown cost
 * that does not say how many parts it left out is one part, so the total that folds it never reads
 * as complete.
 */
function storedCost(value: unknown): TUsageCost {
  const cost = readCostTotal(value);
  return cost.status === 'unknown' && cost.unpriced === undefined
    ? { status: 'unknown', unpriced: 1 }
    : cost;
}

const SOURCE_SCOPES: readonly IUsageSource['scope'][] = [
  'main',
  'subagent',
  'background',
  'side',
  'command',
  'skill',
];

function decodeSource(value: unknown): IUsageSource | undefined {
  if (!isRecord(value)) return undefined;
  const scope = SOURCE_SCOPES.find((candidate) => candidate === value['scope']);
  if (scope === undefined) return undefined;
  const id = nonEmptyString(value['id']);
  const label = nonEmptyString(value['label']);
  return { scope, ...(id ? { id } : {}), ...(label ? { label } : {}) };
}

/** Whether stored observation data names a side call, which is never a turn and has no prompt root. */
export function isSideCallData(data: unknown): boolean {
  return isRecord(data) && decodeSource(data['source'])?.scope === 'side';
}

/** Whether an observation is a turn's; a call made beside the turns is not. */
export function isTurnObservation(observation: IUsageObservation): boolean {
  return observation.source?.scope !== 'side';
}

function decodeSnapshot(value: unknown): IUsageSnapshot | undefined {
  if (!isRecord(value)) return undefined;
  if (value['kind'] !== 'exact' && value['kind'] !== 'estimated') return undefined;
  if (value['scope'] !== 'turn') return undefined;
  const { totalTokens, contextUsedTokens, promptTokens, completionTokens } = value;
  const maxTokens = value['contextMaxTokens'];
  const usedPercentage = value['contextUsedPercentage'];
  if (!isMetric(totalTokens) || !isMetric(contextUsedTokens)) return undefined;
  if (promptTokens !== undefined && !isMetric(promptTokens)) return undefined;
  if (completionTokens !== undefined && !isMetric(completionTokens)) return undefined;
  // The window share is both fields or neither; one without the other is not a readable snapshot.
  if ((maxTokens === undefined) !== (usedPercentage === undefined)) return undefined;
  if (maxTokens !== undefined && (!isMetric(maxTokens) || !isMetric(usedPercentage))) {
    return undefined;
  }
  return {
    kind: value['kind'],
    scope: 'turn',
    totalTokens,
    contextUsedTokens,
    ...(isMetric(maxTokens) && isMetric(usedPercentage)
      ? { contextMaxTokens: maxTokens, contextUsedPercentage: usedPercentage }
      : {}),
    cost: storedCost(value['cost']),
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
  };
}

function decodeModelShare(value: unknown): IUsageModelShare | undefined {
  if (!isRecord(value)) return undefined;
  const providerId = nonEmptyString(value['providerId']);
  const modelId = nonEmptyString(value['modelId']);
  const { promptTokens, completionTokens, totalTokens } = value;
  if (
    !providerId ||
    !modelId ||
    !isMetric(promptTokens) ||
    !isMetric(completionTokens) ||
    !isMetric(totalTokens)
  ) {
    return undefined;
  }
  return {
    providerId,
    modelId,
    promptTokens,
    completionTokens,
    totalTokens,
    cost: storedCost(value['cost']),
  };
}

/** Every share, or none: a partly readable split would misstate what each model spent. */
function decodeModelShares(value: unknown): IUsageModelShare[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const shares = value.map(decodeModelShare);
  return shares.every((share) => share !== undefined) ? (shares as IUsageModelShare[]) : undefined;
}

const SURFACES: readonly NonNullable<IUsageObservation['surface']>[] = [
  'cli',
  'desktop-app',
  'browser',
  'remote',
  'attach',
  'unknown',
];

/**
 * One stored usage observation, or undefined when it cannot be read: an attributing member that is
 * present (the source, the turn, the model, the surface) must be valid, so a value in an older
 * shape adds nothing. The usage and the per-model split are evidence the observation can lack: an
 * unreadable one is omitted, and the observation keeps its identity and outcome. A malformed cost
 * is an unknown one.
 */
export function decodeUsageObservation(value: unknown): IUsageObservation | undefined {
  if (!isRecord(value)) return undefined;
  const usageObservationId = nonEmptyString(value['usageObservationId']);
  const outcome = value['outcome'];
  if (
    !usageObservationId ||
    (outcome !== 'success' && outcome !== 'failure' && outcome !== 'interrupted')
  ) {
    return undefined;
  }
  const optional = <T>(
    member: unknown,
    decode: (raw: unknown) => T | undefined,
  ): T | null | undefined => (member === undefined ? undefined : (decode(member) ?? null));
  const turnId = optional(value['turnId'], nonEmptyString);
  const modelId = optional(value['modelId'], nonEmptyString);
  const providerId = optional(value['providerId'], nonEmptyString);
  const surface = optional(value['surface'], (raw) => SURFACES.find((known) => known === raw));
  const source = optional(value['source'], decodeSource);
  const usage = decodeSnapshot(value['usage']);
  const shares = decodeModelShares(value['modelShares']);
  if ([turnId, modelId, providerId, surface, source].includes(null)) return undefined;
  return {
    usageObservationId,
    outcome,
    ...(turnId ? { turnId } : {}),
    ...(modelId ? { modelId } : {}),
    ...(providerId ? { providerId } : {}),
    ...(shares ? { modelShares: shares } : {}),
    ...(surface ? { surface } : {}),
    ...(source ? { source } : {}),
    ...(usage ? { usage } : {}),
  };
}

/**
 * One stored provider-call trace entry, or undefined when it cannot be read. An invoked call
 * carries the usage it stated and its cost; a call that never reached the provider carries neither.
 * An entry that names no disposition carries no usage.
 */
export function decodeProviderCallTrace(value: unknown): IProviderCallTraceEntry | undefined {
  if (!isRecord(value)) return undefined;
  const { traceId, parentSpanId, spanId, startedAt, endedAt, round } = value;
  const outcome = value['outcome'];
  if (outcome !== 'success' && outcome !== 'failure' && outcome !== 'interrupted') return undefined;
  const disposition = value['disposition'];
  if (
    disposition !== undefined &&
    disposition !== 'invoked' &&
    disposition !== 'cache-hit' &&
    disposition !== 'preflight-refused'
  ) {
    return undefined;
  }
  if (
    typeof traceId !== 'string' ||
    !TRACE_ID.test(traceId) ||
    typeof parentSpanId !== 'string' ||
    !SPAN_ID.test(parentSpanId) ||
    typeof spanId !== 'string' ||
    !SPAN_ID.test(spanId) ||
    typeof startedAt !== 'string' ||
    typeof endedAt !== 'string' ||
    typeof round !== 'number' ||
    !Number.isSafeInteger(round) ||
    round < 1
  ) {
    return undefined;
  }
  const base: IProviderCallTraceEntry = {
    traceId,
    parentSpanId,
    spanId,
    startedAt,
    endedAt,
    outcome,
    round,
    ...(disposition !== undefined ? { disposition } : {}),
  };
  const callId = nonEmptyString(value['callId']);
  const providerId = nonEmptyString(value['providerId']);
  const modelId = nonEmptyString(value['modelId']);
  const identity = {
    ...(callId ? { callId } : {}),
    ...(providerId ? { providerId } : {}),
    ...(modelId ? { modelId } : {}),
  };
  // A call that never reached the provider has no usage or cost to read, whatever the entry says.
  if (disposition !== 'invoked') return { ...base, ...identity };
  return {
    ...base,
    ...identity,
    usage: readCallUsage(value['usage']),
    ...(value['cost'] !== undefined ? { cost: storedCost(value['cost']) } : {}),
  };
}
