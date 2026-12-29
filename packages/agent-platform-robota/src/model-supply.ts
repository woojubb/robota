import {
  isMicroUsdAmount,
  isTokenCount,
  readCallUsage,
  sha256Hex,
  type TProviderCallObservation,
} from '@robota-sdk/agent-core';
import { stableStringify, type IRunRef } from '@robota-sdk/agent-platform';
import { MAX_MODEL_CALLS } from './contract/agent-run.js';

/** A single model supported by the host's supply schedule. Rates belong to the host. */
export interface IModelSupplyPolicy {
  model: string;
  longThreshold: number;
  contextWindow: number;
}

export type TModelCeiling = { nextInputMax: number; nextOutputMax: number } | { nextUnbounded: 1 };

export interface IModelSupply extends IModelSupplyPolicy {
  ceilings: readonly TModelCeiling[];
  /** Only agent.run waits for external results. Persist one opaque pair per provider receipt. */
  receipts?: { run: IRunRef; digests: Map<string, string> };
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
    const run = policy.receipts?.run;
    const request = sha256Hex(
      stableStringify([
        run?.projectId,
        run?.runId,
        call.providerId,
        call.requestId ? ['provider', call.requestId] : ['call', call.callId],
      ]),
    );
    const fingerprint = sha256Hex(stableStringify([request, call.modelId, call.cost, call.usage]));
    const prior = policy.receipts?.digests.get(request);
    if (prior !== undefined) {
      if (prior !== fingerprint) {
        counts.conflictingCalls = (counts.conflictingCalls ?? 0) + 1;
        counts.unverifiedCalls = (counts.unverifiedCalls ?? 0) + 1;
      }
      continue;
    }
    const round = rounds.get(call.source.round);
    const id = ids.get(call.callId);
    const key = round ?? id ?? request;
    const units = confirmed(call, policy, ceiling);
    const previous = seen.get(key);
    if (!previous) seen.set(key, { fingerprint, units });
    else if (previous.fingerprint !== fingerprint) {
      previous.units = undefined;
      counts.conflictingCalls = (counts.conflictingCalls ?? 0) + 1;
    }
    rounds.set(call.source.round, key);
    ids.set(call.callId, key);
  }
  for (const [key, { units, fingerprint }] of seen) {
    if (policy.receipts) {
      if (policy.receipts.digests.size >= MAX_MODEL_CALLS)
        return { conflictingCalls: 1, unverifiedCalls: 1 };
      policy.receipts.digests.set(key, fingerprint);
    }
    const evidence: Record<string, number> = units
      ? { modelCall: 1, ...units }
      : { unverifiedCalls: 1 };
    for (const [name, count] of Object.entries(evidence))
      if (count > 0) counts[name] = (counts[name] ?? 0) + count;
  }
  return counts;
}
