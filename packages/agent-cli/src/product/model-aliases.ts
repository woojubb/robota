import type { TModelAliases } from '@robota-sdk/agent-framework';

/**
 * The short model names an agent definition may write, by the provider name that receives the
 * model. The framework knows no vendor's names, so this product states which names mean which model
 * and for whom; a name defined only for another provider is refused by name rather than sent here.
 */
export const PRODUCT_MODEL_ALIASES: TModelAliases = {
  anthropic: {
    sonnet: 'claude-sonnet-4-6',
    haiku: 'claude-haiku-4-5',
    opus: 'claude-opus-4-6',
  },
};
