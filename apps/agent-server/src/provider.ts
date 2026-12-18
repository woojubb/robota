import { createProviderFromConfig, type IAIProvider } from '@robota-sdk/agent-core';
import { createOpenAIProviderDefinition } from '@robota-sdk/agent-provider/openai';
import { createVercelAIGatewayProviderDefinition } from '@robota-sdk/agent-provider/vercel-ai-gateway';

import type { IServerConfig } from './config.js';

/** What a deployment may name: any OpenAI-compatible endpoint, or the gateway that states its charges. */
const DEFINITIONS = [createOpenAIProviderDefinition(), createVercelAIGatewayProviderDefinition()];
const TIMEOUT_MS = 120_000;

/**
 * Builds the provider each run is answered by. Without a key there is none, and the capabilities that
 * need one are unavailable. One is built at once, so a wrong name or option stops the server at start
 * instead of failing every run.
 */
export function providerFactory(
  config: Pick<IServerConfig, 'provider' | 'defaultModel'>,
): ((model: string) => IAIProvider) | undefined {
  const { type, ...settings } = config.provider;
  if (!settings.apiKey) return undefined;
  const create = (model: string): IAIProvider =>
    createProviderFromConfig({ name: type, model, timeout: TIMEOUT_MS, ...settings }, DEFINITIONS);
  create(config.defaultModel);
  return create;
}
