import { readNativeWebSearchOption } from '@robota-sdk/agent-core';

import {
  DEFAULT_GROQ_PROVIDER_API_KEY_REFERENCE,
  DEFAULT_GROQ_PROVIDER_BASE_URL,
  GROQ_PROVIDER_NAME,
} from './defaults';
import { GroqProvider } from './provider';
import {
  parseExtraBody,
  parseParallelToolCalls,
  probeOpenAICompatibleProfile,
} from '../openai-compatible/index.js';

import type { IProviderDefinition } from '@robota-sdk/agent-core';

const GROQ_API_KEYS_URL = 'https://console.groq.com/keys';

/** Groq names no default model: a profile chooses one. */
export function createGroqProviderDefinition(): IProviderDefinition {
  return {
    type: GROQ_PROVIDER_NAME,
    displayName: 'Groq',
    description: 'Models hosted by Groq. API key required.',
    category: 'cloud-paid',
    defaults: {
      apiKey: DEFAULT_GROQ_PROVIDER_API_KEY_REFERENCE,
      baseURL: DEFAULT_GROQ_PROVIDER_BASE_URL,
    },
    requiresApiKey: true,
    modelCatalog: {
      status: 'unavailable',
      sourceUrl: 'https://console.groq.com/docs/models',
      message: 'Discover available Groq model IDs live from GET /openai/v1/models.',
    },
    setupHelpLinks: [{ kind: 'api-key', label: 'Groq API keys', url: GROQ_API_KEYS_URL }],
    setupSteps: [
      {
        key: 'model',
        title: 'Groq model',
        required: true,
      },
      {
        key: 'apiKey',
        title: 'Groq API key',
        defaultValue: DEFAULT_GROQ_PROVIDER_API_KEY_REFERENCE,
        masked: true,
      },
    ],
    // The explicit service URL bypasses OPENAI_BASE_URL; the OpenAI SDK still reads these headers.
    destinationEnvironment: ['OPENAI_ORG_ID', 'OPENAI_PROJECT_ID'],
    probeProfile: (profile) =>
      probeOpenAICompatibleProfile({
        ...profile,
        baseURL: profile.baseURL ?? DEFAULT_GROQ_PROVIDER_BASE_URL,
      }),
    createProvider: (config) => {
      if (!config.apiKey) throw new Error('Provider groq requires apiKey');
      if (config.options?.durableOperations !== undefined) {
        throw new Error('Provider groq does not support durableOperations');
      }
      if (readNativeWebSearchOption('groq', config.options)) {
        throw new Error(
          'Provider groq does not support native web search. Connect an MCP server that offers web search.',
        );
      }
      const parallelToolCalls = parseParallelToolCalls(config.options?.parallelToolCalls);
      const extraBody = parseExtraBody(config.options?.extraBody);
      return new GroqProvider({
        apiKey: config.apiKey,
        baseURL: config.baseURL ?? DEFAULT_GROQ_PROVIDER_BASE_URL,
        ...(config.timeout !== undefined && { timeout: config.timeout }),
        ...(parallelToolCalls !== undefined && { parallelToolCalls }),
        ...(extraBody !== undefined && { extraBody }),
        defaultModel: config.model,
      });
    },
  };
}
