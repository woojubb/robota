import { readNativeWebSearchOption, readStatedModelsOption } from '@robota-sdk/agent-core';

import {
  DEFAULT_VERCEL_AI_GATEWAY_PROVIDER_API_KEY_REFERENCE,
  DEFAULT_VERCEL_AI_GATEWAY_PROVIDER_BASE_URL,
  VERCEL_AI_GATEWAY_PROVIDER_NAME,
} from './defaults';
import { VercelAIGatewayProvider } from './provider';
import { parseReasoning, parseRouting } from './request-options';
import {
  parseExtraBody,
  parseParallelToolCalls,
  probeOpenAICompatibleProfile,
} from '../openai-compatible/index.js';

import type { IProviderDefinition } from '@robota-sdk/agent-core';

const VERCEL_AI_GATEWAY_DOCUMENTATION = 'https://vercel.com/docs/ai-gateway';

/** The gateway names no default model: a profile chooses one by its gateway model ID. */
export function createVercelAIGatewayProviderDefinition(): IProviderDefinition {
  return {
    type: VERCEL_AI_GATEWAY_PROVIDER_NAME,
    displayName: 'Vercel AI Gateway',
    description: "Models routed by Vercel's AI Gateway. API key required.",
    category: 'cloud-paid',
    defaults: {
      apiKey: DEFAULT_VERCEL_AI_GATEWAY_PROVIDER_API_KEY_REFERENCE,
      baseURL: DEFAULT_VERCEL_AI_GATEWAY_PROVIDER_BASE_URL,
    },
    requiresApiKey: true,
    setupHelpLinks: [
      {
        kind: 'official',
        label: 'Vercel AI Gateway documentation',
        url: VERCEL_AI_GATEWAY_DOCUMENTATION,
      },
    ],
    setupSteps: [
      {
        key: 'model',
        title: 'Gateway model',
        required: true,
      },
      {
        key: 'apiKey',
        title: 'AI Gateway API key',
        defaultValue: DEFAULT_VERCEL_AI_GATEWAY_PROVIDER_API_KEY_REFERENCE,
        masked: true,
      },
    ],
    // The explicit service URL bypasses OPENAI_BASE_URL; the OpenAI SDK still reads these headers.
    destinationEnvironment: ['OPENAI_ORG_ID', 'OPENAI_PROJECT_ID'],
    probeProfile: (profile) =>
      probeOpenAICompatibleProfile({
        ...profile,
        baseURL: profile.baseURL ?? DEFAULT_VERCEL_AI_GATEWAY_PROVIDER_BASE_URL,
      }),
    createProvider: (config) => {
      if (!config.apiKey) throw new Error('Provider vercel-ai-gateway requires apiKey');
      if (config.options?.durableOperations !== undefined) {
        throw new Error('Provider vercel-ai-gateway does not support durableOperations');
      }
      if (readNativeWebSearchOption(VERCEL_AI_GATEWAY_PROVIDER_NAME, config.options)) {
        throw new Error(
          'Provider vercel-ai-gateway does not support native web search. Connect an MCP server that offers web search.',
        );
      }
      const parallelToolCalls = parseParallelToolCalls(config.options?.parallelToolCalls);
      const extraBody = parseExtraBody(config.options?.extraBody);
      const routing = parseRouting(config.options?.routing);
      const reasoning = parseReasoning(config.options?.reasoning);
      const models = readStatedModelsOption(VERCEL_AI_GATEWAY_PROVIDER_NAME, config.options);
      return new VercelAIGatewayProvider({
        apiKey: config.apiKey,
        baseURL: config.baseURL ?? DEFAULT_VERCEL_AI_GATEWAY_PROVIDER_BASE_URL,
        ...(config.timeout !== undefined && { timeout: config.timeout }),
        ...(parallelToolCalls !== undefined && { parallelToolCalls }),
        ...(extraBody !== undefined && { extraBody }),
        ...(routing !== undefined && { routing }),
        ...(reasoning !== undefined && { reasoning }),
        ...(models !== undefined && { models }),
        defaultModel: config.model,
      });
    },
  };
}
