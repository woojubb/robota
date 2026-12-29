import {
  isMicroUsdAmount,
  isTokenCount,
  readCallUsage,
  type TProviderCallObservation,
} from '@robota-sdk/agent-core';

/** A single model supported by the host's supply schedule. Rates belong to the host. */
export interface IModelSupplyPolicy {
  model: string;
  longThreshold: number;
  contextWindow: number;
}

export type TModelCeiling = { nextInputMax: number; nextOutputMax: number } | { nextUnbounded: 1 };

export interface IModelSupply extends IModelSupplyPolicy {
  ceilings: readonly TModelCeiling[];
  /** A run has one model call per loop iteration, each with its own settlement batch. */
  priorRequests?: Set<string>;
}

/**
 * Authorize at most one input token per serialized UTF-8 byte plus 1 KiB for provider framing.
 * This is a customer ceiling. If a tokenizer exceeds it, hold the receipt for reconciliation.
 * Image inputs can expand independently of the text, so reserve the full context window.
 */
export function modelCeiling(
  policy: IModelSupplyPolicy,
  model: string,
  maxOutput: number,
  input: unknown,
  image = false,
): TModelCeiling {
  if (
    !model ||
    model !== policy.model ||
    !isTokenCount(policy.contextWindow) ||
    policy.contextWindow === 0 ||
    !isTokenCount(policy.longThreshold) ||
    !isTokenCount(maxOutput) ||
    maxOutput === 0
  )
    return { nextUnbounded: 1 };
  const bytes = image
    ? policy.contextWindow
    : new TextEncoder().encode(JSON.stringify(input)).length;
  return { nextInputMax: Math.min(policy.contextWindow, bytes + 1024), nextOutputMax: maxOutput };
}

type TInvoked = Extract<TProviderCallObservation, { disposition: 'invoked' }>;

function confirmed(
  call: TInvoked,
  policy: IModelSupplyPolicy,
  ceiling?: TModelCeiling,
): Record<string, number> | undefined {
  const usage = readCallUsage(call.usage);
  if (
    !ceiling ||
    'nextUnbounded' in ceiling ||
    call.modelId !== policy.model ||
    call.cost.status !== 'billed' ||
    !isMicroUsdAmount(call.cost.amountMicroUsd) ||
    usage.provenance !== 'complete' ||
    usage.promptTokens > ceiling.nextInputMax ||
    usage.completionTokens > ceiling.nextOutputMax ||
    // The settlement port has no write TTL. The 5 minute and 1 hour rates are distinct.
    usage.cacheWriteTokens
  )
    return undefined;
  const { promptTokens, completionTokens, cacheReadTokens = 0 } = usage;
  const input = promptTokens - cacheReadTokens;
  return promptTokens > policy.longThreshold
    ? { longInput: input, longOutput: completionTokens, longCacheRead: cacheReadTokens }
    : { input, output: completionTokens, cacheRead: cacheReadTokens };
}

/** Only a successful main inference has a customer unit. Provider spend still includes every attempt. */
export function modelSupply(
  calls: readonly TProviderCallObservation[],
  policy: IModelSupply,
): Record<string, number> {
  const counts: Record<string, number> = {};
  const seen = new Map<string, { fingerprint: string; units?: Record<string, number> }>();
  const rounds = new Map<number, string>();
  const ids = new Map<string, string>();
  const dispatch = new Map<string, number>();
  for (const call of calls) {
    if (call.kind !== 'call' || call.disposition !== 'invoked') continue;
    const at = dispatch.get(call.callId) ?? dispatch.size;
    dispatch.set(call.callId, at);
    const ceiling = policy.ceilings[at];
    if (call.source.kind !== 'round' || call.outcome !== 'success') continue;
    const request = call.requestId
      ? JSON.stringify([call.providerId, call.requestId])
      : call.callId;
    if (policy.priorRequests?.has(request)) continue;
    const round = rounds.get(call.source.round);
    const id = ids.get(call.callId);
    const key = round ?? id ?? request;
    const units = confirmed(call, policy, ceiling);
    const fingerprint = JSON.stringify([request, call.modelId, call.cost, units]);
    const previous = seen.get(key);
    if (!previous) seen.set(key, { fingerprint, units });
    else if (previous.fingerprint !== fingerprint) previous.units = undefined;
    rounds.set(call.source.round, key);
    ids.set(call.callId, key);
  }
  for (const [key, { units }] of seen) {
    policy.priorRequests?.add(key);
    const evidence: Record<string, number> = units
      ? { modelCall: 1, ...units }
      : { unverifiedCalls: 1 };
    for (const [name, count] of Object.entries(evidence))
      if (count > 0) counts[name] = (counts[name] ?? 0) + count;
  }
  return counts;
}
