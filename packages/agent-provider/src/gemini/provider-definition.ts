import { readNativeWebSearchOption, readStatedModelsOption } from '@robota-sdk/agent-core';

import { registerGeminiModelPrices } from './model-prices.js';
import { GEMINI_MODELS, GEMINI_TABLES } from './models.js';
import { GeminiProvider } from './provider';

import type { IProviderDefinition } from '@robota-sdk/agent-core';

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
    defaults: {
      model: DEFAULT_GEMINI_PROVIDER_MODEL,
      apiKey: DEFAULT_GEMINI_PROVIDER_API_KEY_REFERENCE,
    },
    // the SDK embeds this endpoint; declared here for the pre-session doctor only.
    endpoint: { host: 'generativelanguage.googleapis.com', port: 443 },
    modelCatalog: {
      status: 'fallback',
      sourceUrl: GEMINI_MODELS.sources.models.sourceUrl,
      lastVerifiedAt: GEMINI_MODELS.sources.models.verifiedAt,
      entries: GEMINI_TABLES.catalog,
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
    createProvider: (config) => {
      const models = readStatedModelsOption('gemini', config.options);
      return new GeminiProvider({
        apiKey: requireApiKey(config.apiKey),
        defaultModel: config.model,
        ...(readNativeWebSearchOption('gemini', config.options) && { enableWebTools: true }),
        ...(models !== undefined && { models }),
      });
    },
  };
}

function requireApiKey(apiKey: string | undefined): string {
  if (!apiKey) {
    throw new Error('Provider gemini requires apiKey');
  }
  return apiKey;
}
