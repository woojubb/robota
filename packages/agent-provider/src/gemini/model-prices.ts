import { registerModelPrices } from '@robota-sdk/agent-core';

import { GEMINI_TABLES } from './models.js';

/** Explicit, not a module-load effect: the package is side-effect free for bundlers. */
export function registerGeminiModelPrices(): void {
  registerModelPrices(
    ...Object.entries(GEMINI_TABLES.price?.models ?? {}).map(([id, price]) => ({ id, ...price })),
  );
}
