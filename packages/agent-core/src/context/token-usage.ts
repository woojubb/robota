import type { TUniversalMessage, TUniversalMessageMetadata } from '../interfaces/messages.js';

export interface IMessageTokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens?: number;
  /**
   * The part of `inputTokens` the provider served from its prompt cache (a subset of `inputTokens`).
   * Present only when the provider reported it.
   */
  readonly cacheReadTokens?: number;
  /**
   * The part of `inputTokens` the provider wrote into its prompt cache (a subset of `inputTokens`).
   * Present only when the provider reported it.
   */
  readonly cacheWriteTokens?: number;
}

interface IProviderUsageLike {
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly totalTokens?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
}

type TMessageWithProviderUsage = TUniversalMessage & {
  readonly usage?: IProviderUsageLike;
};

/** Read normalized provider usage from a universal message when present. */
export function readTokenUsageFromMessage(
  message: TUniversalMessage,
): IMessageTokenUsage | undefined {
  const metadataUsage = readTokenUsageFromMetadata(message.metadata);
  const topLevelUsage = readTokenUsageFromProviderUsage(
    (message as TMessageWithProviderUsage).usage,
  );
  return metadataUsage ?? topLevelUsage;
}

export function readTokenUsageFromMetadata(
  metadata: TUniversalMessageMetadata | undefined,
): IMessageTokenUsage | undefined {
  if (!metadata) return undefined;

  const direct = readTokenUsageFromProviderUsage({
    inputTokens: numberFromMetadata(metadata, 'inputTokens'),
    outputTokens: numberFromMetadata(metadata, 'outputTokens'),
    promptTokens: numberFromMetadata(metadata, 'promptTokens'),
    completionTokens: numberFromMetadata(metadata, 'completionTokens'),
    totalTokens: numberFromMetadata(metadata, 'totalTokens'),
    cacheReadTokens: numberFromMetadata(metadata, 'cacheReadTokens'),
    cacheWriteTokens: numberFromMetadata(metadata, 'cacheWriteTokens'),
  });
  if (direct) return direct;

  const nested = metadata['usage'];
  if (typeof nested === 'string') {
    return readTokenUsageFromJson(nested);
  }
  if (isNumberRecord(nested)) {
    return readTokenUsageFromProviderUsage(nested);
  }
  return undefined;
}

function readTokenUsageFromJson(value: string): IMessageTokenUsage | undefined {
  try {
    const parsed = JSON.parse(value) as IProviderUsageLike;
    return readTokenUsageFromProviderUsage(parsed);
  } catch {
    // allow-fallback: malformed provider-usage JSON yields no token-usage snapshot (advisory metric)
    return undefined;
  }
}

function readTokenUsageFromProviderUsage(
  usage: IProviderUsageLike | undefined,
): IMessageTokenUsage | undefined {
  if (!usage) return undefined;
  const inputTokens = firstFiniteNumber(usage.inputTokens, usage.promptTokens);
  const outputTokens = firstFiniteNumber(usage.outputTokens, usage.completionTokens);
  if (inputTokens === undefined || outputTokens === undefined) return undefined;
  const totalTokens = firstFiniteNumber(usage.totalTokens);
  const cacheReadTokens = firstFiniteNumber(usage.cacheReadTokens);
  const cacheWriteTokens = firstFiniteNumber(usage.cacheWriteTokens);
  // Cache reads and writes are parts of the input: each is >= 0 and together they fit in it.
  const cacheValid =
    (cacheReadTokens === undefined || cacheReadTokens >= 0) &&
    (cacheWriteTokens === undefined || cacheWriteTokens >= 0) &&
    (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0) <= inputTokens;
  return {
    inputTokens,
    outputTokens,
    ...(totalTokens !== undefined && { totalTokens }),
    ...(cacheValid && cacheReadTokens !== undefined && { cacheReadTokens }),
    ...(cacheValid && cacheWriteTokens !== undefined && { cacheWriteTokens }),
  };
}

function numberFromMetadata(metadata: TUniversalMessageMetadata, key: string): number | undefined {
  const value = metadata[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function firstFiniteNumber(...values: Array<number | undefined>): number | undefined {
  return values.find(
    (value): value is number => typeof value === 'number' && Number.isFinite(value),
  );
}

function isNumberRecord(
  value: TUniversalMessageMetadata[string] | undefined,
): value is Record<string, number> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((item) => typeof item === 'number' && Number.isFinite(item))
  );
}
