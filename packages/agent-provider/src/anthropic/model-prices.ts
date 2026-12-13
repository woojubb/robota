import { registerModelPrices } from '@robota-sdk/agent-core';

import { ANTHROPIC_TABLES } from './models.js';

/** Explicit, not a module-load effect: the package is side-effect free for bundlers. */
export function registerAnthropicModelPrices(): void {
  registerModelPrices(
    ...Object.entries(ANTHROPIC_TABLES.price?.models ?? {}).map(([id, price]) => ({
      id,
      ...price,
    })),
  );
}
