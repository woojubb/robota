import OpenAI from 'openai';

import {
  DEFAULT_GROQ_PROVIDER_BASE_URL,
  GROQ_PROVIDER_LABEL,
  GROQ_PROVIDER_NAME,
} from './defaults';
import { GROQ_LIST_PRICE_CHARGE } from './list-price';
import { GROQ_MODEL_LIMITS, GROQ_MODEL_PRICES } from './model-prices';
import { foldGroqStreamUsage } from './stream-usage';
import {
  OPENAI_WIRE_TOOL_SCHEMA_PROFILE,
  OpenAICompatibleProvider,
} from '../openai-compatible/index.js';

import type {
  IProviderCapabilities,
  IProviderModelLimitsTable,
  IProviderModelPriceTable,
} from '@robota-sdk/agent-core';
import type {
  IOpenAICompatibleProviderOptions,
  IOpenAICompatibleProviderSpec,
} from '../openai-compatible/index.js';

const NOT_NATIVE_WEB_REASON_PREFIX =
  'Groq Chat Completions supports declared function tools, not provider-native';

const GROQ_PROVIDER_CAPABILITIES: IProviderCapabilities = {
  functionCalling: { supported: true },
  nativeWebTools: {
    webSearch: {
      supported: false,
      enabled: false,
      source: 'openai-compatible-chat-completions',
      reason: `${NOT_NATIVE_WEB_REASON_PREFIX} web search.`,
    },
    webFetch: {
      supported: false,
      enabled: false,
      source: 'openai-compatible-chat-completions',
      reason: `${NOT_NATIVE_WEB_REASON_PREFIX} web fetch.`,
    },
  },
};

/**
 * Groq hosts the models it serves and bills them at its own published rates, which a
 * model name alone does not establish: the estimate applies only to calls Groq's own endpoint
 * answered. Its streams may carry usage in a field of its own.
 */
const GROQ_SPEC: IOpenAICompatibleProviderSpec = {
  name: GROQ_PROVIDER_NAME,
  label: GROQ_PROVIDER_LABEL,
  endpoints: [DEFAULT_GROQ_PROVIDER_BASE_URL],
  capabilities: GROQ_PROVIDER_CAPABILITIES,
  toolSchema: OPENAI_WIRE_TOOL_SCHEMA_PROFILE,
  structuredOutput: 'as-asked',
  streamUsage: true,
  normalizeChunk: foldGroqStreamUsage,
  charge: GROQ_LIST_PRICE_CHARGE,
};

export class GroqProvider extends OpenAICompatibleProvider {
  /** Groq's spec names endpoints, so this is always defined here. */
  declare endpointIsVendorDefault: () => boolean;

  constructor(options: IOpenAICompatibleProviderOptions) {
    super(GROQ_SPEC, options, (init) => new OpenAI(init));
  }

  protected override priceTable(): IProviderModelPriceTable {
    return GROQ_MODEL_PRICES;
  }

  /** Limits are Groq's own, so they are stated only while this provider serves Groq's endpoint. */
  protected override limitsTable(): IProviderModelLimitsTable | undefined {
    return this.servesVendorEndpoint() ? GROQ_MODEL_LIMITS : undefined;
  }
}
