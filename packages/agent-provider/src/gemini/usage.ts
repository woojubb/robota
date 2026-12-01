import type { IGoogleUsageMetadata } from './types/api-types';

/** The usage fields agent-core records for one provider call, as message metadata. */
export type TGeminiUsageCounts = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  usageProvenance: 'complete' | 'partial';
  /** The part of `promptTokens` served from cached content; present only when it was reported. */
  cacheReadTokens?: number;
};

/**
 * Map one response's usage metadata to the counts agent-core records, or undefined when the API
 * did not report the three base counts.
 *
 * Thinking models report their thought tokens apart from the candidates count, and they are billed
 * as output and included in the total, so they count toward `completionTokens`. Tool-use prompt
 * tokens are prompt too. The usage is `complete` only when the reported total equals the sum of
 * the parts; a total that disagrees leaves the counts `partial` rather than priced from a guess.
 * The cached-content count is a subset of the prompt and is reported only when it fits in it.
 */
export function mapGeminiUsageMetadata(
  usage: Partial<IGoogleUsageMetadata> | undefined,
): TGeminiUsageCounts | undefined {
  if (
    !usage ||
    typeof usage.promptTokenCount !== 'number' ||
    typeof usage.candidatesTokenCount !== 'number' ||
    typeof usage.totalTokenCount !== 'number'
  ) {
    return undefined;
  }
  const promptTokens = usage.promptTokenCount + (usage.toolUsePromptTokenCount ?? 0);
  const completionTokens = usage.candidatesTokenCount + (usage.thoughtsTokenCount ?? 0);
  const cached = usage.cachedContentTokenCount;
  return {
    promptTokens,
    completionTokens,
    totalTokens: usage.totalTokenCount,
    usageProvenance:
      usage.totalTokenCount === promptTokens + completionTokens ? 'complete' : 'partial',
    ...(typeof cached === 'number' &&
      cached >= 0 &&
      cached <= promptTokens && { cacheReadTokens: cached }),
  };
}
