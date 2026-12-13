import { readStatedModelsOption } from '@robota-sdk/agent-core';

import {
  DEFAULT_DEEPSEEK_PROVIDER_API_KEY_REFERENCE,
  DEFAULT_DEEPSEEK_PROVIDER_BASE_URL,
  DEFAULT_DEEPSEEK_PROVIDER_MODEL,
} from './defaults';
import { DEEPSEEK_MODELS, DEEPSEEK_TABLES } from './models';
import { DeepSeekProvider } from './provider';
import { probeOpenAICompatibleProfile } from '../openai-compatible/index.js';

import type { TDeepSeekReasoningEffort, TDeepSeekThinkingMode } from './types';
import type { IProviderDefinition, TUniversalValue } from '@robota-sdk/agent-core';

const DEEPSEEK_API_KEY_URL = 'https://platform.deepseek.com/api_keys';
const DEEPSEEK_SETUP_SOURCE_URL = 'https://api-docs.deepseek.com/';
const DEEPSEEK_SETUP_LAST_VERIFIED_AT = '2026-05-08';
const DEEPSEEK_SETUP_HELP_LINKS: NonNullable<IProviderDefinition['setupHelpLinks']> = [
  {
    kind: 'api-key',
    label: 'DeepSeek API keys',
    url: DEEPSEEK_API_KEY_URL,
    sourceUrl: DEEPSEEK_SETUP_SOURCE_URL,
    lastVerifiedAt: DEEPSEEK_SETUP_LAST_VERIFIED_AT,
  },
];

export function createDeepSeekProviderDefinition(): IProviderDefinition {
  return {
    type: 'deepseek',
    displayName: 'DeepSeek',
    description: 'High performance at low cost. API key required.',
    category: 'cloud-paid',
    defaults: {
      model: DEFAULT_DEEPSEEK_PROVIDER_MODEL,
      apiKey: DEFAULT_DEEPSEEK_PROVIDER_API_KEY_REFERENCE,
      baseURL: DEFAULT_DEEPSEEK_PROVIDER_BASE_URL,
    },
    modelCatalog: {
      status: 'fallback',
      sourceUrl: DEEPSEEK_MODELS.sources.models.sourceUrl,
      lastVerifiedAt: DEEPSEEK_MODELS.sources.models.verifiedAt,
      entries: DEEPSEEK_TABLES.catalog,
    },
    setupHelpLinks: DEEPSEEK_SETUP_HELP_LINKS,
    setupSteps: [
      {
        key: 'baseURL',
        title: 'DeepSeek OpenAI-compatible base URL',
        defaultValue: DEFAULT_DEEPSEEK_PROVIDER_BASE_URL,
      },
      {
        key: 'model',
        title: 'DeepSeek model',
        defaultValue: DEFAULT_DEEPSEEK_PROVIDER_MODEL,
      },
      {
        key: 'apiKey',
        title: 'DeepSeek API key',
        defaultValue: DEFAULT_DEEPSEEK_PROVIDER_API_KEY_REFERENCE,
        masked: true,
      },
    ],
    requiresApiKey: true,
    probeProfile: probeOpenAICompatibleProfile,
    // Built on the OpenAI SDK: its base URL variable is read only when none is configured, and a
    // default is (the parent applies it), but it still sends the organization and project these name.
    destinationEnvironment: ['OPENAI_BASE_URL', 'OPENAI_ORG_ID', 'OPENAI_PROJECT_ID'],
    createProvider: (config) => {
      const options = parseDeepSeekProviderOptions(config.options);
      const models = readStatedModelsOption('deepseek', config.options);
      return new DeepSeekProvider({
        apiKey: requireApiKey(config.apiKey),
        ...(config.baseURL !== undefined && { baseURL: config.baseURL }),
        ...(config.timeout !== undefined && { timeout: config.timeout }),
        ...(options.thinking !== undefined && { thinking: options.thinking }),
        ...(options.reasoningEffort !== undefined && { reasoningEffort: options.reasoningEffort }),
        defaultModel: config.model,
        ...(models !== undefined && { models }),
      });
    },
  };
}

function requireApiKey(apiKey: string | undefined): string {
  if (!apiKey) {
    throw new Error('Provider deepseek requires apiKey');
  }
  return apiKey;
}

function parseDeepSeekProviderOptions(options: Record<string, TUniversalValue> | undefined): {
  thinking?: TDeepSeekThinkingMode;
  reasoningEffort?: TDeepSeekReasoningEffort;
} {
  const thinking = parseThinkingMode(options?.['thinking']);
  const reasoningEffort = parseReasoningEffort(options?.['reasoningEffort']);
  return {
    ...(thinking !== undefined && { thinking }),
    ...(reasoningEffort !== undefined && { reasoningEffort }),
  };
}

function parseThinkingMode(value: TUniversalValue | undefined): TDeepSeekThinkingMode | undefined {
  if (value === true) return 'enabled';
  if (value === false) return 'disabled';
  if (value === 'enabled' || value === 'disabled') return value;
  const record = asRecord(value);
  const type = record?.['type'];
  return type === 'enabled' || type === 'disabled' ? type : undefined;
}

function parseReasoningEffort(
  value: TUniversalValue | undefined,
): TDeepSeekReasoningEffort | undefined {
  if (
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'xhigh' ||
    value === 'max'
  ) {
    return value;
  }
  return undefined;
}

function asRecord(value: TUniversalValue | undefined): Record<string, TUniversalValue> | undefined {
  if (value === null || value === undefined || value instanceof Date || Array.isArray(value)) {
    return undefined;
  }
  return typeof value === 'object' ? value : undefined;
}
