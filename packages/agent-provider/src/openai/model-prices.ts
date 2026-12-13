import { registerModelPrices } from '@robota-sdk/agent-core';

import { OPENAI_TABLES } from './models.js';

/** Explicit, not a module-load effect: the package is side-effect free for bundlers. */
export function registerOpenAIModelPrices(): void {
  registerModelPrices(
    ...Object.entries(OPENAI_TABLES.price?.models ?? {}).map(([id, price]) => ({ id, ...price })),
  );
}
