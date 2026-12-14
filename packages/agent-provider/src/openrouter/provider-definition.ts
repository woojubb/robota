import { readNativeWebSearchOption } from '@robota-sdk/agent-core';

import {
  DEFAULT_OPENROUTER_PROVIDER_API_KEY_REFERENCE,
  DEFAULT_OPENROUTER_PROVIDER_BASE_URL,
  DEFAULT_OPENROUTER_PROVIDER_MODEL,
} from './defaults';
import { OpenRouterProvider } from './provider';
import {
  parseExtraBody,
  parseParallelToolCalls,
  probeOpenAICompatibleProfile,
} from '../openai-compatible/index.js';

import type { IProviderDefinition } from '@robota-sdk/agent-core';

const OPENROUTER_AUTH_DOCUMENTATION = 'https://openrouter.ai/docs/guides/overview/auth/oauth';

export function createOpenRouterProviderDefinition(): IProviderDefinition {
  return {
    type: 'openrouter',
    displayName: 'OpenRouter',
    description: 'Connect in your browser or enter an OpenRouter API key.',
    category: 'cloud-paid',
    connectionMethods: ['api-key', 'browser'],
    defaults: {
      apiKey: DEFAULT_OPENROUTER_PROVIDER_API_KEY_REFERENCE,
      baseURL: DEFAULT_OPENROUTER_PROVIDER_BASE_URL,
      model: DEFAULT_OPENROUTER_PROVIDER_MODEL,
    },
    requiresApiKey: true,
    modelCatalog: {
      status: 'unavailable',
      sourceUrl: 'https://openrouter.ai/docs/guides/overview/models',
      message: 'Discover available OpenRouter model IDs live from GET /api/v1/models.',
    },
    setupHelpLinks: [
      {
        kind: 'api-key',
        label: 'OpenRouter API keys',
        url: 'https://openrouter.ai/keys',
        sourceUrl: OPENROUTER_AUTH_DOCUMENTATION,
        lastVerifiedAt: '2026-10-09',
      },
      {
        kind: 'official',
        label: 'OpenRouter browser connection',
        url: OPENROUTER_AUTH_DOCUMENTATION,
      },
    ],
    setupSteps: [
      {
        key: 'apiKey',
        title: 'OpenRouter API key',
        defaultValue: DEFAULT_OPENROUTER_PROVIDER_API_KEY_REFERENCE,
        masked: true,
      },
      {
        key: 'model',
        title: 'OpenRouter model',
        defaultValue: DEFAULT_OPENROUTER_PROVIDER_MODEL,
        required: true,
      },
    ],
    // The explicit service URL bypasses OPENAI_BASE_URL; the OpenAI SDK still reads these headers.
    destinationEnvironment: ['OPENAI_ORG_ID', 'OPENAI_PROJECT_ID'],
    probeProfile: (profile) =>
      probeOpenAICompatibleProfile({
        ...profile,
        baseURL: profile.baseURL ?? DEFAULT_OPENROUTER_PROVIDER_BASE_URL,
      }),
    createProvider: (config) => {
      if (!config.apiKey) throw new Error('Provider openrouter requires apiKey');
      if (config.options?.durableOperations !== undefined) {
        throw new Error('Provider openrouter does not support durableOperations');
      }
      if (readNativeWebSearchOption('openrouter', config.options)) {
        throw new Error(
          'Provider openrouter does not support native web search. Connect an MCP server that offers web search.',
        );
      }
      const parallelToolCalls = parseParallelToolCalls(config.options?.parallelToolCalls);
      const extraBody = parseExtraBody(config.options?.extraBody);
      return new OpenRouterProvider({
        apiKey: config.apiKey,
        baseURL: config.baseURL ?? DEFAULT_OPENROUTER_PROVIDER_BASE_URL,
        ...(config.timeout !== undefined && { timeout: config.timeout }),
        ...(parallelToolCalls !== undefined && { parallelToolCalls }),
        ...(extraBody !== undefined && { extraBody }),
        defaultModel: config.model,
      });
    },
  };
}
