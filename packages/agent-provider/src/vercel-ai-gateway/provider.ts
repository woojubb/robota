import OpenAI from 'openai';

import {
  DEFAULT_VERCEL_AI_GATEWAY_PROVIDER_BASE_URL,
  VERCEL_AI_GATEWAY_PROVIDER_LABEL,
  VERCEL_AI_GATEWAY_PROVIDER_NAME,
} from './defaults';
import { VERCEL_AI_GATEWAY_GENERATION_CHARGE } from './generation-charge';
import { parseReasoning, parseRouting } from './request-options';
import {
  OPENAI_WIRE_TOOL_SCHEMA_PROFILE,
  OpenAICompatibleProvider,
} from '../openai-compatible/index.js';

import type { IVercelAIGatewayReasoning, IVercelAIGatewayRouting } from './request-options';
import type { IChatOptions, IProviderCapabilities } from '@robota-sdk/agent-core';
import type {
  IOpenAICompatibleProviderOptions,
  IOpenAICompatibleProviderSpec,
  TSharedOpenAICompatibleRequestParams,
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

export interface IVercelAIGatewayProviderOptions extends IOpenAICompatibleProviderOptions {
  /** Who may serve a call; without it the service chooses, and falls back to others when one fails. */
  routing?: IVercelAIGatewayRouting;
  /**
   * Whether a model thinks before it answers; without it the model's own default holds. A call that names
   * an effort of its own is not told to think less than it asked for.
   */
  reasoning?: IVercelAIGatewayReasoning;
}

export class VercelAIGatewayProvider extends OpenAICompatibleProvider {
  /** The gateway's spec names endpoints, so this is always defined here. */
  declare endpointIsVendorDefault: () => boolean;

  private readonly reasoning: IVercelAIGatewayReasoning | undefined;

  constructor(options: IVercelAIGatewayProviderOptions) {
    const { routing: statedRouting, reasoning: statedReasoning, ...rest } = options;
    const routing = parseRouting(statedRouting);
    const reasoning = parseReasoning(statedReasoning);
    if (routing && rest.extraBody && 'providerOptions' in rest.extraBody)
      throw new Error('extraBody cannot set providerOptions beside routing');
    if (reasoning && rest.executor)
      throw new Error('reasoning cannot be used with an executor, which carries no request body');
    super(
      VERCEL_AI_GATEWAY_SPEC,
      // A request-body field like any other extra one, so an executor, which carries none, refuses it.
      routing
        ? {
            ...rest,
            extraBody: { ...rest.extraBody, providerOptions: { gateway: { ...routing } } },
          }
        : rest,
      (init) => new OpenAI(init),
    );
    this.reasoning = reasoning;
  }

  protected override extendRequest(
    request: TSharedOpenAICompatibleRequestParams & Record<string, unknown>,
    options: IChatOptions | undefined,
  ): TSharedOpenAICompatibleRequestParams & Record<string, unknown> {
    const effort = options?.effort ?? 'auto';
    const asksToThink = effort !== 'auto' && effort !== 'none';
    if (!this.reasoning || (asksToThink && !this.reasoning.enabled)) return request;
    return { ...request, reasoning: { ...this.reasoning } };
  }
}
