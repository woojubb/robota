import OpenAI from 'openai';

import { DEFAULT_OPENROUTER_PROVIDER_BASE_URL } from './defaults';
import { OPENROUTER_USAGE_CHARGE } from './usage-charge';
import {
  OPENAI_WIRE_TOOL_SCHEMA_PROFILE,
  OpenAICompatibleProvider,
} from '../openai-compatible/index.js';

import type { IOpenAICompatibleProviderOptions } from '../openai-compatible/index.js';
import type { IProviderCapabilities } from '@robota-sdk/agent-core';
import type { IOpenAICompatibleProviderSpec } from '../openai-compatible/index.js';

const NOT_NATIVE_WEB_REASON_PREFIX =
  'OpenRouter Chat Completions supports declared function tools, not provider-native';

/** What the service can be asked for as a whole; the model behind a request decides the rest. */
const OPENROUTER_PROVIDER_CAPABILITIES: IProviderCapabilities = {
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
 * OpenRouter is a service with behaviour of its own, not a vendor's model host: it routes a request
 * to other vendors' models and debits the account for it, so its endpoint is never a vendor default
 * and it is the first provider to read a charge.
 */
const OPENROUTER_SPEC: IOpenAICompatibleProviderSpec = {
  name: 'openrouter',
  label: 'OpenRouter',
  endpoints: [DEFAULT_OPENROUTER_PROVIDER_BASE_URL],
  forwardsToOtherVendors: true,
  capabilities: OPENROUTER_PROVIDER_CAPABILITIES,
  toolSchema: OPENAI_WIRE_TOOL_SCHEMA_PROFILE,
  structuredOutput: 'as-asked',
  streamUsage: true,
  charge: OPENROUTER_USAGE_CHARGE,
};

export class OpenRouterProvider extends OpenAICompatibleProvider {
  /** OpenRouter's spec names endpoints, so this is always defined here. */
  declare endpointIsVendorDefault: () => boolean;

  constructor(options: IOpenAICompatibleProviderOptions) {
    super(OPENROUTER_SPEC, options, (init) => new OpenAI(init));
  }
}
