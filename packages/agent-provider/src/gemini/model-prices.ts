import { registerModelPrices, type IModelPriceDefinition } from '@robota-sdk/agent-core';

/**
 * Gemini paid-tier list prices (text/image/video input), USD per million tokens — https://ai.google.dev/gemini-api/docs/pricing (verified 2026-12-01).
 * Explicit-cache storage is billed per hour, not per request token, so it is not a price here.
 */
export const GEMINI_MODEL_PRICES: readonly IModelPriceDefinition[] = [
  {
    id: 'gemini-3-flash-preview',
    inputPerMillion: 0.5,
    outputPerMillion: 3,
    cacheReadPerMillion: 0.05,
  },
];

/** Explicit, not a module-load effect: the package is side-effect free for bundlers. */
export function registerGeminiModelPrices(): void {
  registerModelPrices(...GEMINI_MODEL_PRICES);
}
