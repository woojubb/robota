import { registerModelPrices, type IModelPriceDefinition } from '@robota-sdk/agent-core';

/**
 * Claude list prices, USD per million tokens — https://platform.claude.com/docs/en/about-claude/pricing (verified 2026-12-01).
 * The cache write rate is the 5-minute-TTL rate, the TTL this adapter's cache markers use.
 */
export const ANTHROPIC_MODEL_PRICES: readonly IModelPriceDefinition[] = [
  {
    id: 'claude-fable-5-2',
    inputPerMillion: 8,
    outputPerMillion: 40,
    cacheReadPerMillion: 0.2,
    cacheWritePerMillion: 10,
  },
  {
    id: 'claude-fable-5-1',
    inputPerMillion: 10,
    outputPerMillion: 50,
    cacheReadPerMillion: 0.25,
    cacheWritePerMillion: 12.5,
  },
  {
    id: 'claude-fable-5',
    inputPerMillion: 10,
    outputPerMillion: 50,
    cacheReadPerMillion: 1,
    cacheWritePerMillion: 12.5,
  },
  {
    id: 'claude-opus-5-5',
    inputPerMillion: 4,
    outputPerMillion: 20,
    cacheReadPerMillion: 0.2,
    cacheWritePerMillion: 5,
  },
  {
    id: 'claude-opus-5',
    inputPerMillion: 5,
    outputPerMillion: 25,
    cacheReadPerMillion: 0.5,
    cacheWritePerMillion: 6.25,
  },
  {
    id: 'claude-opus-4-8',
    inputPerMillion: 5,
    outputPerMillion: 25,
    cacheReadPerMillion: 0.5,
    cacheWritePerMillion: 6.25,
  },
  {
    id: 'claude-opus-4-7',
    inputPerMillion: 5,
    outputPerMillion: 25,
    cacheReadPerMillion: 0.5,
    cacheWritePerMillion: 6.25,
  },
  {
    id: 'claude-opus-4-6',
    inputPerMillion: 5,
    outputPerMillion: 25,
    cacheReadPerMillion: 0.5,
    cacheWritePerMillion: 6.25,
  },
  {
    id: 'claude-opus-4-5',
    inputPerMillion: 5,
    outputPerMillion: 25,
    cacheReadPerMillion: 0.5,
    cacheWritePerMillion: 6.25,
  },
  {
    id: 'claude-opus-4-5-20251101',
    inputPerMillion: 5,
    outputPerMillion: 25,
    cacheReadPerMillion: 0.5,
    cacheWritePerMillion: 6.25,
  },
  {
    id: 'claude-sonnet-5-5',
    inputPerMillion: 2,
    outputPerMillion: 10,
    cacheReadPerMillion: 0.1,
    cacheWritePerMillion: 2.5,
  },
  {
    id: 'claude-sonnet-5',
    inputPerMillion: 2,
    outputPerMillion: 10,
    cacheReadPerMillion: 0.2,
    cacheWritePerMillion: 2.5,
  },
  {
    id: 'claude-sonnet-4-6',
    inputPerMillion: 3,
    outputPerMillion: 15,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
  },
  {
    id: 'claude-sonnet-4-5',
    inputPerMillion: 3,
    outputPerMillion: 15,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
  },
  {
    id: 'claude-sonnet-4-5-20250929',
    inputPerMillion: 3,
    outputPerMillion: 15,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
  },
  {
    id: 'claude-haiku-5-5',
    inputPerMillion: 0.1,
    outputPerMillion: 0.5,
    cacheReadPerMillion: 0.01,
    cacheWritePerMillion: 0.125,
    longPrompt: {
      aboveInputTokens: 100_000,
      inputPerMillion: 0.5,
      outputPerMillion: 2.5,
      cacheReadPerMillion: 0.05,
      cacheWritePerMillion: 0.625,
    },
  },
  {
    id: 'claude-haiku-4-5',
    inputPerMillion: 1,
    outputPerMillion: 5,
    cacheReadPerMillion: 0.1,
    cacheWritePerMillion: 1.25,
  },
  {
    id: 'claude-haiku-4-5-20251001',
    inputPerMillion: 1,
    outputPerMillion: 5,
    cacheReadPerMillion: 0.1,
    cacheWritePerMillion: 1.25,
  },
];

/** Explicit, not a module-load effect: the package is side-effect free for bundlers. */
export function registerAnthropicModelPrices(): void {
  registerModelPrices(...ANTHROPIC_MODEL_PRICES);
}
