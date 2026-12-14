import {
  modelStepProviderDefinitions,
  productProviderDefinitions,
} from '../../product/provider-definitions.js';
import type { IProviderDefinition } from '@robota-sdk/agent-core';

/** The definitions a subagent worker is handed when its entry adds nothing to the product's own set. */
export function workerDefinitions(): readonly IProviderDefinition[] {
  return modelStepProviderDefinitions(productProviderDefinitions());
}
