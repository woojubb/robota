import type { IGoogleUsageMetadata } from './types/api-types';
import type { IProviderCallStatement } from '@robota-sdk/agent-core';

/**
 * Map one response's usage metadata to the counts a call statement carries, exactly as the endpoint
 * gave them, or undefined when the API did not report the three base counts.
 *
 * Thinking models report their thought tokens apart from the candidates count, and they are billed
 * as output, so they count toward `completionTokens`. Tool-use prompt tokens are prompt too. The
 * total is the wire's own and is never recomputed: whether it agrees with its parts is for the
 * consumer to rule. The cached-content count is a subset of the prompt and is stated only when it
 * fits in it.
 */
export function mapGeminiUsageMetadata(
  usage: Partial<IGoogleUsageMetadata> | undefined,
): IProviderCallStatement['usage'] | undefined {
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
    ...(typeof cached === 'number' &&
      cached >= 0 &&
      cached <= promptTokens && { cacheReadTokens: cached }),
  };
}
