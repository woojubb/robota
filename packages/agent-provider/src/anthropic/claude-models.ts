import { registerModelMetadata, type IModelDefinition } from '@robota-sdk/agent-core';

import { ANTHROPIC_MODELS, ANTHROPIC_TABLES } from './models.js';

/** Claude model metadata for core's process-wide registry, projected from the model rows. */
export const CLAUDE_MODELS: Record<string, IModelDefinition> = Object.fromEntries(
  Object.entries(ANTHROPIC_TABLES.limits?.models ?? {}).map(([id, limits]) => {
    const rowId = ANTHROPIC_MODELS.snapshots?.[id] ?? id;
    return [
      id,
      {
        id,
        name: ANTHROPIC_MODELS.rows[rowId]?.displayName ?? id,
        contextWindow: limits.contextWindow ?? 0,
        maxOutput: limits.maxOutput ?? 0,
      },
    ];
  }),
);

/**
 * Importing this module IS the statement that these models are available: a session sized before a
 * provider instance happens to be constructed would otherwise fall back for a model this package can
 * describe exactly. Explicit as well, so a bundler that drops a bare import still registers them.
 */
export function registerClaudeModels(): void {
  registerModelMetadata(...Object.values(CLAUDE_MODELS));
}

registerClaudeModels();
