import { traceHeadersFor } from '@robota-sdk/agent-core';
import OpenAI from 'openai';

import { QWEN_CAPABILITY_TABLE } from './capability-table';
import {
  DEFAULT_QWEN_PROVIDER_RESPONSES_BASE_URL,
  QWEN_PROVIDER_BASE_URLS,
  QWEN_PROVIDER_RESPONSES_BASE_URLS,
} from './defaults';
import { QWEN_TABLES } from './models';
import { getQwenProviderCapabilities } from './provider-capabilities';
import { chatStreamWithQwenResponsesApi, chatWithQwenResponsesApi } from './responses-chat';
import { hasQwenBuiltInWebTools } from './responses-converter';
import { readClientBaseUrl } from '../openai-compatible/call-billing.js';
import { OpenAICompatibleProvider } from '../openai-compatible/index.js';

import type { IQwenProviderOptions } from './types';
import type { IOpenAICompatibleProviderSpec } from '../openai-compatible/index.js';
import type {
  IChatOptions,
  IProviderCapabilityTable,
  IProviderModelLimitsTable,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

const QWEN_RESPONSES_ENDPOINTS = Object.values(QWEN_PROVIDER_RESPONSES_BASE_URLS);

function qwenSpec(options: IQwenProviderOptions): IOpenAICompatibleProviderSpec {
  return {
    name: 'qwen',
    label: 'Qwen',
    endpoints: Object.values(QWEN_PROVIDER_BASE_URLS),
    capabilities: getQwenProviderCapabilities(options),
    capabilityTable: QWEN_CAPABILITY_TABLE,
  };
}

/**
 * Qwen on the shared OpenAI-compatible provider. It adds the Responses surface, which built-in web
 * tools select; every other call is the shared Chat Completions call.
 */
export class QwenProvider extends OpenAICompatibleProvider {
  /** Qwen's spec names endpoints and a table, so both are always defined here. */
  declare endpointIsVendorDefault: () => boolean;
  declare capabilityTable: () => IProviderCapabilityTable;

  private readonly responsesClient?: OpenAI;
  private readonly qwenOptions: IQwenProviderOptions;

  constructor(options: IQwenProviderOptions) {
    super(qwenSpec(options), options, (init) => new OpenAI(init));
    this.qwenOptions = options;

    if (!this.executor) {
      this.responsesClient =
        options.client ??
        new OpenAI({
          apiKey: options.apiKey as string,
          baseURL: options.responsesBaseURL ?? DEFAULT_QWEN_PROVIDER_RESPONSES_BASE_URL,
          ...(options.timeout !== undefined && { timeout: options.timeout }),
        });
    }
  }

  /** Limits the vendor published are the model's own, so they answer on any endpoint. */
  protected override limitsTable(): IProviderModelLimitsTable | undefined {
    return QWEN_TABLES.limits;
  }

  override async chat(
    messages: TUniversalMessage[],
    options?: IChatOptions,
  ): Promise<TUniversalMessage> {
    if (this.usesResponsesApi()) {
      this.validateMessages(messages);
      this.validateNativeWebTools(options?.nativeWebTools);
      this.validateTools(options?.tools);
      return chatWithQwenResponsesApi(this.responsesCall(messages, options));
    }
    return super.chat(messages, options);
  }

  override async *chatStream(
    messages: TUniversalMessage[],
    options?: IChatOptions,
  ): AsyncIterable<TUniversalMessage> {
    if (this.usesResponsesApi()) {
      this.validateMessages(messages);
      this.validateNativeWebTools(options?.nativeWebTools);
      this.validateTools(options?.tools);
      yield* chatStreamWithQwenResponsesApi(this.responsesCall(messages, options));
      return;
    }
    yield* super.chatStream(messages, options);
  }

  override validateConfig(): boolean {
    return super.validateConfig() && (!this.shouldUseResponsesApi() || !!this.responsesClient);
  }

  /**
   * Chat Completions and Responses can be different clients on different origins, so each call site
   * computes its own trace header from the client it actually uses.
   */
  private responsesTraceHeaders(
    options: IChatOptions | undefined,
  ): Readonly<Record<string, string>> {
    if (this.executor) return {};
    const baseUrl = readClientBaseUrl(this.responsesClient);
    if (baseUrl === undefined) return {};
    return traceHeadersFor(baseUrl, options?.outboundTraceContext);
  }

  private responsesCall(
    messages: TUniversalMessage[],
    options: IChatOptions | undefined,
  ): Parameters<typeof chatWithQwenResponsesApi>[0] {
    return {
      client: this.responsesClient,
      messages,
      chatOptions: this.projectChatOptions(options),
      defaultModel: this.qwenOptions.defaultModel,
      builtInWebTools: this.qwenOptions.builtInWebTools,
      onTextDelta: this.onTextDelta,
      requestHeaders: this.responsesTraceHeaders(options),
      billing: { endpoints: QWEN_RESPONSES_ENDPOINTS },
    };
  }

  private shouldUseResponsesApi(): boolean {
    return hasQwenBuiltInWebTools(this.qwenOptions.builtInWebTools);
  }

  private usesResponsesApi(): boolean {
    return !this.executor && this.shouldUseResponsesApi();
  }
}
