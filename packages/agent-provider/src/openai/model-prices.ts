import { registerModelPrices, type IModelPriceDefinition } from '@robota-sdk/agent-core';

/**
 * OpenAI standard-tier list prices, USD per million tokens — https://platform.openai.com/docs/pricing (verified 2026-12-01).
 * Exact GPT-4o snapshot rates are documented at https://openai.com/index/api-prompt-caching/.
 * `cacheReadPerMillion` is the cached-input rate; OpenAI declares no cache write rate.
 */
export const OPENAI_MODEL_PRICES: readonly IModelPriceDefinition[] = [
  {
    id: 'gpt-5.1',
    inputPerMillion: 1.25,
    outputPerMillion: 10,
    cacheReadPerMillion: 0.125,
  },
  {
    id: 'gpt-4.1',
    inputPerMillion: 2,
    outputPerMillion: 8,
    cacheReadPerMillion: 0.5,
  },
  {
    id: 'gpt-4.1-mini',
    inputPerMillion: 0.4,
    outputPerMillion: 1.6,
    cacheReadPerMillion: 0.1,
  },
  {
    id: 'gpt-4o',
    inputPerMillion: 2.5,
    outputPerMillion: 10,
    cacheReadPerMillion: 1.25,
  },
  {
    id: 'gpt-4o-2024-08-06',
    inputPerMillion: 2.5,
    outputPerMillion: 10,
    cacheReadPerMillion: 1.25,
  },
  {
    id: 'gpt-4o-mini',
    inputPerMillion: 0.15,
    outputPerMillion: 0.6,
    cacheReadPerMillion: 0.075,
  },
  {
    id: 'gpt-4o-mini-2024-07-18',
    inputPerMillion: 0.15,
    outputPerMillion: 0.6,
    cacheReadPerMillion: 0.075,
  },
  {
    id: 'o3',
    inputPerMillion: 2,
    outputPerMillion: 8,
    cacheReadPerMillion: 0.5,
  },
];

/** Explicit, not a module-load effect: the package is side-effect free for bundlers. */
export function registerOpenAIModelPrices(): void {
  registerModelPrices(...OPENAI_MODEL_PRICES);
}
