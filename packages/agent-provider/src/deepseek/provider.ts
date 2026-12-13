import OpenAI from 'openai';

import { DEEPSEEK_PROVIDER_CAPABILITIES } from './capabilities';
import { DEEPSEEK_CAPABILITY_TABLE } from './capability-table';
import { DEFAULT_DEEPSEEK_PROVIDER_BASE_URL } from './defaults';
import { DEEPSEEK_TABLES } from './models';
import { OpenAICompatibleProvider } from '../openai-compatible/index.js';

import type { IDeepSeekProviderOptions, TDeepSeekReasoningEffort } from './types';
import type {
  IOpenAICompatibleProviderSpec,
  TSharedOpenAICompatibleRequestParams,
} from '../openai-compatible/index.js';
import type {
  IChatOptions,
  IProviderCapabilityTable,
  IProviderModelLimitsTable,
} from '@robota-sdk/agent-core';

/**
 * DeepSeek does support function calling, which is all a provider-granular answer can honestly say;
 * the per-MODEL question is the capability table, which the execution seam asks before offering any.
 */
const DEEPSEEK_SPEC: IOpenAICompatibleProviderSpec = {
  name: 'deepseek',
  label: 'DeepSeek',
  endpoints: [DEFAULT_DEEPSEEK_PROVIDER_BASE_URL],
  capabilities: DEEPSEEK_PROVIDER_CAPABILITIES,
  capabilityTable: DEEPSEEK_CAPABILITY_TABLE,
};

export class DeepSeekProvider extends OpenAICompatibleProvider {
  /** DeepSeek's spec names endpoints and a table, so both are always defined here. */
  declare endpointIsVendorDefault: () => boolean;
  declare capabilityTable: () => IProviderCapabilityTable;

  private readonly thinking: IDeepSeekProviderOptions['thinking'];
  private readonly reasoningEffort: TDeepSeekReasoningEffort | undefined;

  constructor(options: IDeepSeekProviderOptions) {
    super(DEEPSEEK_SPEC, options, (init) => new OpenAI(init));
    this.thinking = options.thinking;
    this.reasoningEffort = options.reasoningEffort;
  }

  /** Limits the vendor published are the model's own, so they answer on any endpoint. */
  protected override limitsTable(): IProviderModelLimitsTable | undefined {
    return DEEPSEEK_TABLES.limits;
  }

  protected override extendRequest(
    request: TSharedOpenAICompatibleRequestParams & Record<string, unknown>,
    _options: IChatOptions | undefined,
  ): TSharedOpenAICompatibleRequestParams & Record<string, unknown> {
    return {
      ...request,
      ...(this.thinking !== undefined && { thinking: { type: this.thinking } }),
      ...(this.reasoningEffort !== undefined && { reasoning_effort: this.reasoningEffort }),
    };
  }
}
