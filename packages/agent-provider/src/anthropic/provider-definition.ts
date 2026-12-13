import {
  type IProviderDefinition,
  readNativeWebSearchOption,
  readStatedModelsOption,
} from '@robota-sdk/agent-core';

import { registerClaudeModels } from './claude-models.js';
import { registerAnthropicModelPrices } from './model-prices.js';
import { ANTHROPIC_MODELS, ANTHROPIC_TABLES } from './models.js';
import { AnthropicProvider } from './provider';

export const DEFAULT_ANTHROPIC_PROVIDER_MODEL = 'claude-sonnet-4-6';
export const DEFAULT_ANTHROPIC_PROVIDER_API_KEY_ENV = 'ANTHROPIC_API_KEY';
export const DEFAULT_ANTHROPIC_PROVIDER_API_KEY_REFERENCE = `$ENV:${DEFAULT_ANTHROPIC_PROVIDER_API_KEY_ENV}`;
const ANTHROPIC_API_KEY_URL = 'https://platform.claude.com/settings/keys';
const ANTHROPIC_SETUP_SOURCE_URL = 'https://platform.claude.com/docs/en/api/overview';
const ANTHROPIC_SETUP_LAST_VERIFIED_AT = '2026-05-08';
const ANTHROPIC_SETUP_HELP_LINKS: NonNullable<IProviderDefinition['setupHelpLinks']> = [
  {
    kind: 'api-key',
    label: 'Anthropic API keys',
    url: ANTHROPIC_API_KEY_URL,
    sourceUrl: ANTHROPIC_SETUP_SOURCE_URL,
    lastVerifiedAt: ANTHROPIC_SETUP_LAST_VERIFIED_AT,
  },
];

export function createAnthropicProviderDefinition(): IProviderDefinition {
  registerClaudeModels();
  registerAnthropicModelPrices();
  return {
    type: 'anthropic',
    displayName: 'Anthropic',
    description: 'Claude series — strong at coding tasks. API key required.',
    category: 'cloud-paid',
    nativeWebTools: () => ['webSearch'],
    defaults: {
      model: DEFAULT_ANTHROPIC_PROVIDER_MODEL,
      apiKey: DEFAULT_ANTHROPIC_PROVIDER_API_KEY_REFERENCE,
    },
    // the SDK embeds this endpoint; declared here for the pre-session doctor only.
    endpoint: { host: 'api.anthropic.com', port: 443 },
    modelCatalog: {
      status: 'fallback',
      sourceUrl: ANTHROPIC_MODELS.sources.models.sourceUrl,
      lastVerifiedAt: ANTHROPIC_MODELS.sources.models.verifiedAt,
      entries: ANTHROPIC_TABLES.catalog,
    },
    setupHelpLinks: ANTHROPIC_SETUP_HELP_LINKS,
    setupSteps: [
      {
        key: 'apiKey',
        title: 'Anthropic API key',
        defaultValue: DEFAULT_ANTHROPIC_PROVIDER_API_KEY_REFERENCE,
        masked: true,
      },
      {
        key: 'model',
        title: 'Anthropic model',
        defaultValue: DEFAULT_ANTHROPIC_PROVIDER_MODEL,
      },
    ],
    requiresApiKey: true,
    // The Anthropic SDK falls back to these when no base URL is configured, and adds a bearer
    // token from the second.
    destinationEnvironment: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'],
    createProvider: (config) => {
      const models = readStatedModelsOption('anthropic', config.options);
      return new AnthropicProvider({
        apiKey: requireAnthropicApiKey(config.apiKey),
        ...(config.baseURL !== undefined && { baseURL: config.baseURL }),
        ...(config.timeout !== undefined && { timeout: config.timeout }),
        ...(readNativeWebSearchOption('anthropic', config.options) && { enableWebTools: true }),
        defaultModel: config.model,
        ...(models !== undefined && { models }),
      });
    },
  };
}

function requireAnthropicApiKey(apiKey: string | undefined): string {
  if (!apiKey) {
    throw new Error('Provider anthropic requires apiKey');
  }
  return apiKey;
}
