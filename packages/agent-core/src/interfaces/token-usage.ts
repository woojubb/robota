/**
 * Token usage statistics
 */
export interface ITokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/** Provider usage carries the prompt-cache counts without widening the shared token usage triple. */
export interface ITokenUsageWithPromptCache extends ITokenUsage {
  /**
   * The part of `promptTokens` the provider served from its prompt cache — a subset of
   * `promptTokens`, not an addition to it. Present only when the provider reported it.
   */
  cacheReadTokens?: number;
  /**
   * The part of `promptTokens` the provider wrote into its prompt cache — a subset of
   * `promptTokens`, not an addition to it. Present only when the provider reported it.
   */
  cacheWriteTokens?: number;
}
