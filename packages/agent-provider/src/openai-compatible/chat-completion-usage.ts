import type { ITokenUsageWithPromptCache } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

/**
 * The counts a Chat Completions usage states (a response's `usage`, or the final streamed usage
 * chunk), exactly as the endpoint gave them. A count the endpoint did not state stays missing, and a
 * stated total is never recomputed: whether the counts agree is core's decision.
 * `prompt_tokens_details.cached_tokens` is the part of `prompt_tokens` served from the prompt cache.
 */
export function parseChatCompletionUsage(
  usage: OpenAI.CompletionUsage,
): Partial<ITokenUsageWithPromptCache> {
  const cachedTokens = usage.prompt_tokens_details?.cached_tokens;
  return {
    ...(usage.prompt_tokens != null && { promptTokens: usage.prompt_tokens }),
    ...(usage.completion_tokens != null && { completionTokens: usage.completion_tokens }),
    ...(usage.total_tokens != null && { totalTokens: usage.total_tokens }),
    ...(cachedTokens != null && { cacheReadTokens: cachedTokens }),
  };
}
