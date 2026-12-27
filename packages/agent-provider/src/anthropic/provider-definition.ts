import {
  getIncompatibleCredentialMessage,
  type IProviderDefinition,
  type IProviderDefinitionConfig,
  readNativeWebSearchOption,
  readStatedModelsOption,
} from '@robota-sdk/agent-core';

import { ANTHROPIC_API_KEY_REQUIREMENT } from './api-key-requirement.js';
import { ANTHROPIC_TABLES } from './models.js';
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
    modelCatalog: ANTHROPIC_TABLES.catalog,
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
    credentialRequirement: ANTHROPIC_API_KEY_REQUIREMENT,
    // The SDK can add a bearer token even when the caller supplies a base URL and an API key.
    destinationEnvironment: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'],
    createProvider: (config) => {
      const models = readStatedModelsOption('anthropic', config.options);
      return new AnthropicProvider({
        apiKey: requireAnthropicApiKey(config),
        ...(config.baseURL !== undefined && { baseURL: config.baseURL }),
        ...(config.timeout !== undefined && { timeout: config.timeout }),
        ...(readNativeWebSearchOption('anthropic', config.options) && { enableWebTools: true }),
        defaultModel: config.model,
        ...(models !== undefined && { models }),
      });
    },
  };
}

function requireAnthropicApiKey({
  apiKey,
  apiKeyEnv,
  sourceEnvVar,
}: IProviderDefinitionConfig): string {
  const message = getIncompatibleCredentialMessage(
    ANTHROPIC_API_KEY_REQUIREMENT,
    apiKey,
    apiKeyEnv ?? sourceEnvVar,
  );
  if (message) throw new Error(message);
  if (!apiKey) {
    throw new Error('Provider anthropic requires apiKey');
  }
  return apiKey;
}
