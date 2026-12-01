import { readNativeWebSearchOption } from '@robota-sdk/agent-core';

import {
  GEMINI_MODEL_LAST_VERIFIED_AT,
  GEMINI_MODEL_SOURCE_URL,
  GEMINI_PRO_PREVIEW_MODEL,
} from './model-catalog-metadata.js';
import { registerGeminiModelPrices } from './model-prices.js';
import { GeminiProvider } from './provider';

import type { IProviderDefinition } from '@robota-sdk/agent-core';

export {
  GEMINI_MODEL_LAST_VERIFIED_AT,
  GEMINI_MODEL_SOURCE_URL,
} from './model-catalog-metadata.js';

export const DEFAULT_GEMINI_PROVIDER_API_KEY_ENV = 'GEMINI_API_KEY';
export const DEFAULT_GEMINI_PROVIDER_API_KEY_REFERENCE = `$ENV:${DEFAULT_GEMINI_PROVIDER_API_KEY_ENV}`;
export const DEFAULT_GEMINI_PROVIDER_MODEL = 'gemini-3-flash-preview';
const GEMINI_API_KEY_URL = 'https://aistudio.google.com/apikey';
const GEMINI_SETUP_SOURCE_URL = 'https://ai.google.dev/gemini-api/docs/api-key';
const GEMINI_SETUP_LAST_VERIFIED_AT = '2026-05-08';
const GEMINI_SETUP_HELP_LINKS: NonNullable<IProviderDefinition['setupHelpLinks']> = [
  {
    kind: 'api-key',
    label: 'Google AI Studio API keys',
    url: GEMINI_API_KEY_URL,
    sourceUrl: GEMINI_SETUP_SOURCE_URL,
    lastVerifiedAt: GEMINI_SETUP_LAST_VERIFIED_AT,
  },
];

export function createGeminiProviderDefinition(): IProviderDefinition {
  registerGeminiModelPrices();
  return {
    type: 'gemini',
    aliases: ['google'],
    displayName: 'Gemini',
    description: 'Google Gemini series — free tier available.',
    category: 'cloud-free',
    // Google Search is not declared for a host's default, though a profile can ask for it: Google's
    // terms attach conditions to showing and storing grounded results that only the host can meet.
    // Interim provider-level cost, migrated from the former llm-text-gemini node.
    costPerTokenUsd: 0.0005,
    defaults: {
      model: DEFAULT_GEMINI_PROVIDER_MODEL,
      apiKey: DEFAULT_GEMINI_PROVIDER_API_KEY_REFERENCE,
    },
    // the SDK embeds this endpoint; declared here for the pre-session doctor only.
    endpoint: { host: 'generativelanguage.googleapis.com', port: 443 },
    modelCatalog: {
      status: 'fallback',
      sourceUrl: GEMINI_MODEL_SOURCE_URL,
      lastVerifiedAt: GEMINI_MODEL_LAST_VERIFIED_AT,
      entries: [
        {
          id: DEFAULT_GEMINI_PROVIDER_MODEL,
          displayName: 'Gemini 3 Flash Preview',
          capabilities: ['tools', 'vision', 'json_schema', 'reasoning', 'streaming'],
          lifecycle: 'preview',
          sourceUrl: GEMINI_MODEL_SOURCE_URL,
          lastVerifiedAt: GEMINI_MODEL_LAST_VERIFIED_AT,
        },
        {
          id: GEMINI_PRO_PREVIEW_MODEL,
          displayName: 'Gemini 3.1 Pro Preview',
          capabilities: ['tools', 'vision', 'json_schema', 'reasoning', 'streaming'],
          lifecycle: 'preview',
          sourceUrl: GEMINI_MODEL_SOURCE_URL,
          lastVerifiedAt: GEMINI_MODEL_LAST_VERIFIED_AT,
        },
      ],
    },
    setupHelpLinks: GEMINI_SETUP_HELP_LINKS,
    setupSteps: [
      {
        key: 'model',
        title: 'Gemini model',
        defaultValue: DEFAULT_GEMINI_PROVIDER_MODEL,
      },
      {
        key: 'apiKey',
        title: 'Gemini API key',
        defaultValue: DEFAULT_GEMINI_PROVIDER_API_KEY_REFERENCE,
        masked: true,
      },
    ],
    requiresApiKey: true,
    // The Google GenAI SDK reads these on its own: Vertex mode sends the key to a different host.
    destinationEnvironment: [
      'GOOGLE_GENAI_USE_VERTEXAI',
      'GOOGLE_CLOUD_PROJECT',
      'GOOGLE_CLOUD_LOCATION',
      'GOOGLE_GEMINI_BASE_URL',
      'GOOGLE_VERTEX_BASE_URL',
      'GOOGLE_APPLICATION_CREDENTIALS',
    ],
    createProvider: (config) =>
      new GeminiProvider({
        apiKey: requireApiKey(config.apiKey),
        defaultModel: config.model,
        ...(readNativeWebSearchOption('gemini', config.options) && { enableWebTools: true }),
      }),
  };
}

function requireApiKey(apiKey: string | undefined): string {
  if (!apiKey) {
    throw new Error('Provider gemini requires apiKey');
  }
  return apiKey;
}
