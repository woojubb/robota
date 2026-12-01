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

function safeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Keep billing/telemetry stricter than context-window heuristics: only adapter-attested totals count. */
export function verifiedProviderCallUsage(message: TUniversalMessage | undefined): IVerifiedProviderCallUsage {
  const marker = message?.metadata?.['usageProvenance'];
  if (marker === 'partial') return { provenance: 'partial' };
  if (message === undefined || marker !== 'complete') return { provenance: 'absent' };

  const topLevel = (message as TUniversalMessage & {
    usage?: {
      promptTokens?: unknown;
      completionTokens?: unknown;
      totalTokens?: unknown;
      cacheReadTokens?: unknown;
      cacheWriteTokens?: unknown;
    };
  }).usage;
  const metadata = message.metadata;
  const promptTokens = topLevel?.promptTokens ?? metadata?.['promptTokens'] ?? metadata?.['inputTokens'];
  const completionTokens = topLevel?.completionTokens ?? metadata?.['completionTokens'] ?? metadata?.['outputTokens'];
  const totalTokens = topLevel?.totalTokens ?? metadata?.['totalTokens'];
  const cacheReadTokens = topLevel?.cacheReadTokens ?? metadata?.['cacheReadTokens'];
  const cacheWriteTokens = topLevel?.cacheWriteTokens ?? metadata?.['cacheWriteTokens'];
  if (
    typeof promptTokens !== 'number' || !Number.isSafeInteger(promptTokens) || promptTokens < 0 ||
    typeof completionTokens !== 'number' || !Number.isSafeInteger(completionTokens) || completionTokens < 0 ||
    !Number.isSafeInteger(promptTokens + completionTokens) ||
    (totalTokens !== undefined && totalTokens !== promptTokens + completionTokens)
  ) return { provenance: 'absent' };

  const billedCostUsd = billedCosts.get(message);
  const estimatedCostUsd = estimatedCosts.get(message);
  return {
    provenance: 'complete',
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    ...(billedCostUsd !== undefined && { billedCostUsd }),
    ...(estimatedCostUsd !== undefined && { estimatedCostUsd }),
    ...attestedCacheCounts(promptTokens, cacheReadTokens, cacheWriteTokens),
  };
}

/**
 * Cache reads and writes are subsets of the prompt. Each must be a safe integer >= 0 and together
 * they must fit in the prompt; an inconsistent pair is dropped whole, keeping the rest of the usage.
 */
function attestedCacheCounts(
  promptTokens: number,
  cacheReadTokens: unknown,
  cacheWriteTokens: unknown,
): { cacheReadTokens?: number; cacheWriteTokens?: number } {
  const readOk = cacheReadTokens === undefined || safeCount(cacheReadTokens);
  const writeOk = cacheWriteTokens === undefined || safeCount(cacheWriteTokens);
  if (!readOk || !writeOk) return {};
  const read = (cacheReadTokens as number | undefined) ?? 0;
  const write = (cacheWriteTokens as number | undefined) ?? 0;
  if (read + write > promptTokens) return {};
  return {
    ...(cacheReadTokens !== undefined && { cacheReadTokens: cacheReadTokens as number }),
    ...(cacheWriteTokens !== undefined && { cacheWriteTokens: cacheWriteTokens as number }),
  };
}
