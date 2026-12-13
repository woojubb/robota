import { isTokenCount, readCallUsage } from '../context/call-cost';

import type { TUniversalMessage } from '../interfaces/messages';

export type TProviderUsageProvenance = 'complete' | 'partial' | 'absent';

export interface IVerifiedProviderCallUsage {
  readonly provenance: TProviderUsageProvenance;
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly totalTokens?: number;
  /** Provider-reported charge for this response. Null marks a missing or invalid charge. */
  readonly billedCostUsd?: number | null;
  /** Estimate for the verified request route. Null means its price could not be established. */
  readonly estimatedCostUsd?: number | null;
  /** The part of `promptTokens` served from the provider's prompt cache, when it was reported. */
  readonly cacheReadTokens?: number;
  /** The part of `promptTokens` the provider wrote into its prompt cache, when it was reported. */
  readonly cacheWriteTokens?: number;
}

// Keep the attestation on the live response, outside serialized messages and arbitrary metadata.
const billedCosts = new WeakMap<TUniversalMessage, number | null>();
const estimatedCosts = new WeakMap<TUniversalMessage, number | null>();

/** Attest a charge from an adapter that verified the billing response's origin. */
export function attestProviderBilledCost<T extends TUniversalMessage>(
  message: T,
  cost: number | null | undefined,
): T {
  if (cost === null || (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0)) {
    billedCosts.set(message, cost);
  }
  return message;
}

/** Attach a request-local list-price estimate, with null reserving an explicit unknown price. */
export function attestProviderEstimatedCost<T extends TUniversalMessage>(
  message: T,
  cost: number | null | undefined,
): T {
  if (cost !== undefined) {
    estimatedCosts.set(
      message,
      typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null,
    );
  }
  return message;
}

export interface IProviderCallSettlement {
  readonly usage: IVerifiedProviderCallUsage;
  readonly providerRequestId?: string;
}

export function captureProviderCallSettlement(message: TUniversalMessage): IProviderCallSettlement {
  const providerRequestId = message.metadata?.['providerRequestId'];
  return {
    usage: verifiedProviderCallUsage(message),
    ...(typeof providerRequestId === 'string' && { providerRequestId }),
  };
}

/** Keep billing/telemetry stricter than context-window heuristics: only adapter-attested totals count. */
export function verifiedProviderCallUsage(message: TUniversalMessage | undefined): IVerifiedProviderCallUsage {
  const marker = message?.metadata?.['usageProvenance'];
  if (marker === 'partial') return { provenance: 'partial' };
  if (message === undefined || marker !== 'complete') return { provenance: 'absent' };

  const topLevel = (message as TUniversalMessage & {
    usage?: Record<string, unknown>;
  }).usage;
  const metadata = message.metadata;
  const promptTokens = topLevel?.promptTokens ?? metadata?.['promptTokens'] ?? metadata?.['inputTokens'];
  const completionTokens = topLevel?.completionTokens ?? metadata?.['completionTokens'] ?? metadata?.['outputTokens'];
  const totalTokens = topLevel?.totalTokens ?? metadata?.['totalTokens'];
  // An adapter may omit the total of a consistent pair; the stated total, when present, must agree.
  const stated = readCallUsage({
    promptTokens,
    completionTokens,
    totalTokens:
      totalTokens === undefined && isTokenCount(promptTokens) && isTokenCount(completionTokens)
        ? promptTokens + completionTokens
        : totalTokens,
    cacheReadTokens: topLevel?.cacheReadTokens ?? metadata?.['cacheReadTokens'],
    cacheWriteTokens: topLevel?.cacheWriteTokens ?? metadata?.['cacheWriteTokens'],
  });
  // Counts that disagree are never forwarded: the call is partial, as the marker `partial` is.
  if (stated.provenance !== 'complete') return { provenance: 'partial' };

  const billedCostUsd = billedCosts.get(message);
  const estimatedCostUsd = estimatedCosts.get(message);
  return {
    provenance: 'complete',
    promptTokens: stated.promptTokens,
    completionTokens: stated.completionTokens,
    totalTokens: stated.totalTokens,
    ...(billedCostUsd !== undefined && { billedCostUsd }),
    ...(estimatedCostUsd !== undefined && { estimatedCostUsd }),
    ...(stated.cacheReadTokens !== undefined && { cacheReadTokens: stated.cacheReadTokens }),
    ...(stated.cacheWriteTokens !== undefined && { cacheWriteTokens: stated.cacheWriteTokens }),
  };
}
