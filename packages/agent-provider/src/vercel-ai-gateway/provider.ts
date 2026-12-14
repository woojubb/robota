import OpenAI from 'openai';

import {
  DEFAULT_VERCEL_AI_GATEWAY_PROVIDER_BASE_URL,
  VERCEL_AI_GATEWAY_PROVIDER_LABEL,
  VERCEL_AI_GATEWAY_PROVIDER_NAME,
} from './defaults';
import { VERCEL_AI_GATEWAY_GENERATION_CHARGE } from './generation-charge';
import {
  OPENAI_WIRE_TOOL_SCHEMA_PROFILE,
  OpenAICompatibleProvider,
} from '../openai-compatible/index.js';

import type { IProviderCapabilities } from '@robota-sdk/agent-core';
import type {
  IOpenAICompatibleProviderOptions,
  IOpenAICompatibleProviderSpec,
} from '../openai-compatible/index.js';

const NOT_NATIVE_WEB_REASON_PREFIX =
  'Vercel AI Gateway Chat Completions supports declared function tools, not provider-native';

/** What the service can be asked for as a whole; the model behind a request decides the rest. */
const VERCEL_AI_GATEWAY_PROVIDER_CAPABILITIES: IProviderCapabilities = {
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
 * The gateway routes a request to other vendors' models and debits the account for it, so its
 * endpoint is never a vendor default. The debit is the charge it states in each reply's usage.
 */
const VERCEL_AI_GATEWAY_SPEC: IOpenAICompatibleProviderSpec = {
  name: VERCEL_AI_GATEWAY_PROVIDER_NAME,
  label: VERCEL_AI_GATEWAY_PROVIDER_LABEL,
  endpoints: [DEFAULT_VERCEL_AI_GATEWAY_PROVIDER_BASE_URL],
  forwardsToOtherVendors: true,
  capabilities: VERCEL_AI_GATEWAY_PROVIDER_CAPABILITIES,
  toolSchema: OPENAI_WIRE_TOOL_SCHEMA_PROFILE,
  structuredOutput: 'as-asked',
  streamUsage: true,
  charge: VERCEL_AI_GATEWAY_GENERATION_CHARGE,
};

export class VercelAIGatewayProvider extends OpenAICompatibleProvider {
  /** The gateway's spec names endpoints, so this is always defined here. */
  declare endpointIsVendorDefault: () => boolean;

  constructor(options: IOpenAICompatibleProviderOptions) {
    super(VERCEL_AI_GATEWAY_SPEC, options, (init) => new OpenAI(init));
  }
}
