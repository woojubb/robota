import { ConfigurationError, randomId, requireTimerLimit } from '@robota-sdk/agent-core';
import { AbstractClientProvider } from '../client-provider';
import { STRICT_TOOL_SCHEMA_PROFILE } from '@robota-sdk/agent-core';
import OpenAI from 'openai';

import {
  assertExtraBodyExecutor,
  OPENAI_WIRE_TOOL_SCHEMA_PROFILE,
  parseExtraBody,
} from '../openai-compatible/index';

import {
  chatStreamWithOpenAIChatCompletions,
  chatWithOpenAIChatCompletions,
} from './chat-completions-chat';
import { servesOpenAIEndpoint } from './endpoint';
import { OPENAI_TABLES } from './models.js';
import {
  assertParallelToolCallsExecutor,
  parseOpenAIParallelToolCalls,
} from './parallel-tool-policy';
import { chatStreamWithOpenAIResponsesApi, chatWithOpenAIResponsesApi } from './responses-chat';
import { modelOffersWebSearch } from './responses-web-search';

import type { IPayloadLogger } from './interfaces/payload-logger';
import type { TOpenAICompatibleExtraBody } from '../openai-compatible/index';
import type { IOpenAIProviderOptions, TOpenAIApiSurface } from './types';
import type {
  TUniversalMessage,
  IChatOptions,
  IAssistantMessage,
  IProviderCapabilities,
  IProviderModelEffortTable,
  IProviderModelLimitsTable,
  IProviderModelPriceTable,
  IProviderNativeWebToolCapability,
  IToolSchemaProjectionProfile,
  TTextDeltaCallback,
} from '@robota-sdk/agent-core';

/**
 * OpenAI provider implementation for ConversationAgent
 *
 * Provides integration with OpenAI models through the ConversationAgent provider contract.
 * Uses OpenAI SDK native types internally for optimal performance and feature support.
 *
 * @public
 */
export class OpenAIProvider extends AbstractClientProvider<IOpenAIProviderOptions> {
  override readonly name = 'openai';
  override readonly version = '1.0.0';

  protected override readonly client?: OpenAI;
  private readonly apiSurface: TOpenAIApiSurface;
  private readonly parallelToolCalls: boolean | undefined;
  private readonly extraBody: TOpenAICompatibleExtraBody | undefined;
  private readonly payloadLogger: IPayloadLogger | undefined;
  // A reply's items belong to the account that made them and OpenAI keeps them for a limited time,
  // so only the instance that recorded them sends them back, which also leaves out a process that
  // restarted.
  private readonly replayOwner = randomId();

  /**
   * Optional callback for text deltas during streaming.
   * Set by the consumer (e.g., Session) to receive real-time text chunks.
   * When set, chat() uses streaming internally while still returning
   * the complete assembled message.
   */
  onTextDelta?: TTextDeltaCallback;

  constructor(options: IOpenAIProviderOptions) {
    super(options, options.logger);
    if (options.timeout !== undefined) requireTimerLimit('timeout', options.timeout);
    this.parallelToolCalls = parseOpenAIParallelToolCalls(
      options.parallelToolCalls,
      options.apiSurface,
    );
    assertParallelToolCallsExecutor(this.parallelToolCalls, options.executor !== undefined);
    this.extraBody = parseExtraBody(options.extraBody);
    assertExtraBodyExecutor(this.extraBody, options.executor !== undefined);
    this.apiSurface = resolveApiSurface(options);
    validateOpenAIProviderNativeWebTools(this.apiSurface, options);

    if (!this.executor) {
      if (options.client) {
        this.client = options.client;
      } else if (options.apiKey) {
        this.client = new OpenAI({
          apiKey: options.apiKey,
          ...(options.organization && { organization: options.organization }),
          ...(options.timeout !== undefined && { timeout: options.timeout }),
          ...(options.baseURL && { baseURL: options.baseURL }),
        });
      } else {
        throw new ConfigurationError('Either OpenAI client, apiKey, or executor is required');
      }
    }

    this.payloadLogger = options.payloadLogger;
  }

  override async chat(
    messages: TUniversalMessage[],
    options?: IChatOptions,
  ): Promise<TUniversalMessage> {
    assertParallelToolCallsExecutor(this.parallelToolCalls, this.executor !== undefined);
    assertExtraBodyExecutor(this.extraBody, this.executor !== undefined);
    this.validateMessages(messages);
    this.validateNativeWebTools(options?.nativeWebTools);
    const resolvedOptions = this.resolveEffortOptions(options);

    if (this.executor) {
      try {
        const result = await this.executeViaExecutorOrDirect(messages, resolvedOptions);
        if (result.modelEffortOutcome === undefined) {
          this.publishModelEffortOutcome(
            'responses.reasoning.effort',
            resolvedOptions,
            'opaque-executor',
          );
        }
        return result.message;
      } catch (error) {
        this.logger.error(
          'OpenAI Provider executor chat error:',
          error instanceof Error ? error.message : String(error),
        );
        throw error;
      }
    }

    if (this.apiSurface === 'responses') {
      const response = await chatWithOpenAIResponsesApi({
        client: this.client,
        messages,
        chatOptions: this.projectChatOptions(resolvedOptions),
        providerOptions: this.options,
        parallelToolCalls: this.parallelToolCalls,
        extraBody: this.extraBody,
        onTextDelta: this.onTextDelta,
        requestHeaders: this.traceRequestHeaders(resolvedOptions),
        replayOwner: this.replayOwner,
        onSettlement: resolvedOptions?.onSettlement,
        estimateCost: (model, usage, units) => this.estimatedCost(model, usage, units),
      });
      this.publishModelEffortOutcome('responses.reasoning.effort', resolvedOptions);
      return response;
    }

    const response = await chatWithOpenAIChatCompletions({
      client: this.client,
      messages,
      chatOptions: this.projectChatOptions(resolvedOptions),
      providerOptions: this.options,
      parallelToolCalls: this.parallelToolCalls,
      extraBody: this.extraBody,
      payloadLogger: this.payloadLogger,
      logger: this.logger,
      onTextDelta: this.onTextDelta,
      requestHeaders: this.traceRequestHeaders(resolvedOptions),
      estimate: ({ model, usage }) => this.estimatedCost(model, usage),
    });
    this.publishModelEffortOutcome('responses.reasoning.effort', resolvedOptions);
    return response;
  }

  override async *chatStream(
    messages: TUniversalMessage[],
    options?: IChatOptions,
  ): AsyncIterable<TUniversalMessage> {
    assertParallelToolCallsExecutor(this.parallelToolCalls, this.executor !== undefined);
    assertExtraBodyExecutor(this.extraBody, this.executor !== undefined);
    this.validateNativeWebTools(options?.nativeWebTools);
    const resolvedOptions = this.resolveEffortOptions(options);

    if (this.executor) {
      try {
        let executorOutcomeSeen = false;
        for await (const event of this.executeStreamViaExecutorOrDirect(
          messages,
          resolvedOptions,
        )) {
          if (event.kind === 'message') {
            yield event.message;
          } else {
            executorOutcomeSeen = event.modelEffortOutcome !== undefined;
          }
        }
        if (!executorOutcomeSeen) {
          this.publishModelEffortOutcome(
            'responses.reasoning.effort',
            resolvedOptions,
            'opaque-executor',
          );
        }
        return;
      } catch (error) {
        this.logger.error(
          'OpenAI Provider executor stream error:',
          error instanceof Error ? error.message : String(error),
        );
        throw error;
      }
    }

    yield* this.streamDirect(messages, resolvedOptions);
  }

  private async *streamDirect(
    messages: TUniversalMessage[],
    resolvedOptions: IChatOptions | undefined,
  ): AsyncIterable<TUniversalMessage> {
    if (this.apiSurface === 'responses') {
      yield* chatStreamWithOpenAIResponsesApi({
        client: this.client,
        messages,
        chatOptions: this.projectChatOptions(resolvedOptions),
        providerOptions: this.options,
        parallelToolCalls: this.parallelToolCalls,
        extraBody: this.extraBody,
        onTextDelta: this.onTextDelta,
        requestHeaders: this.traceRequestHeaders(resolvedOptions),
        replayOwner: this.replayOwner,
        onSettlement: resolvedOptions?.onSettlement,
        estimateCost: (model, usage, units) => this.estimatedCost(model, usage, units),
      });
      this.publishModelEffortOutcome('responses.reasoning.effort', resolvedOptions);
      return;
    }

    yield* chatStreamWithOpenAIChatCompletions({
      client: this.client,
      messages,
      chatOptions: this.projectChatOptions(resolvedOptions),
      providerOptions: this.options,
      parallelToolCalls: this.parallelToolCalls,
      extraBody: this.extraBody,
      payloadLogger: this.payloadLogger,
      logger: this.logger,
      onTextDelta: this.onTextDelta,
      requestHeaders: this.traceRequestHeaders(resolvedOptions),
      estimate: ({ model, usage }) => this.estimatedCost(model, usage),
    });
    this.publishModelEffortOutcome('responses.reasoning.effort', resolvedOptions);
  }

  /**
   * This provider declares no capability table — nobody has verified one for OpenAI, and
   * inventing one would be a fabricated claim. It can still answer THIS question honestly, which is
   * why the endpoint signal is not a field on the table.
   *
   * It matters most here of all the providers: setting `baseURL` also switches the API surface to
   * `chat-completions` (see `resolveApiSurface`), so the advertised gateway configuration is exactly
   * the one where a structured request is least likely to be enforced by whatever is on the far end.
   */
  endpointIsVendorDefault(): boolean {
    return this.servesVendorEndpoint();
  }

  /** The one endpoint condition: the cost rule, the effort table and the vendor-default answers share it. */
  protected override servesVendorEndpoint(): boolean {
    return servesOpenAIEndpoint(this.client, this.executor !== undefined);
  }

  protected override traceRequestHeaders(
    options: IChatOptions | undefined,
  ): Readonly<Record<string, string>> {
    return {
      ...super.traceRequestHeaders(options),
      ...(this.options.durableOperations === true ? { 'Idempotency-Key': randomId() } : {}),
    };
  }

  override effortTable(): IProviderModelEffortTable | undefined {
    return this.apiSurface === 'responses' && this.servesVendorEndpoint()
      ? OPENAI_TABLES.effort
      : undefined;
  }

  /** Facts the vendor published are the model's own, so they answer on any endpoint. */
  protected override limitsTable(): IProviderModelLimitsTable | undefined {
    return OPENAI_TABLES.limits;
  }

  /**
   * The table is the standard tier's list price with the default cache lifetime: another service tier
   * or cache lifetime has no price here.
   */
  protected override priceTable(): IProviderModelPriceTable | undefined {
    return this.selectsNonStandardServiceTier() || this.selectsLongerCacheLifetime()
      ? undefined
      : OPENAI_TABLES.price;
  }

  /** The tier is chosen through the extra request body; unset, null and `default` are the standard tier. */
  private selectsNonStandardServiceTier(): boolean {
    const tier = this.extraBody?.['service_tier'];
    return tier !== undefined && tier !== null && tier !== 'default';
  }

  /** The lifetime is chosen there too; unset and `30m` are the default, and a longer one costs more to write. */
  private selectsLongerCacheLifetime(): boolean {
    const cache = this.extraBody?.['prompt_cache_options'] as { ttl?: unknown } | null | undefined;
    return cache?.ttl != null && cache.ttl !== '30m';
  }

  /**
   * Strict mode's supported subset is documented; non-strict accepts standard JSON Schema
   * except that the API answers `array schema missing items` and `object schema missing properties`
   * in either mode. Both the Responses and Chat Completions surfaces honor `strictTools` identically
   * (§ Profiles).
   */
  protected override projectionProfile(): IToolSchemaProjectionProfile | undefined {
    return this.options.strictTools
      ? { ...STRICT_TOOL_SCHEMA_PROFILE, providerName: 'openai' }
      : { ...OPENAI_WIRE_TOOL_SCHEMA_PROFILE, providerName: 'openai' };
  }

  override supportsTools(): boolean {
    return true;
  }

  override getCapabilities(): IProviderCapabilities {
    const source =
      this.apiSurface === 'chat-completions'
        ? 'openai-compatible-chat-completions'
        : 'openai-responses';
    return {
      functionCalling: { supported: true },
      nativeWebTools: {
        webSearch: describeWebSearch(this.apiSurface, this.options, source),
        webFetch: {
          supported: false,
          enabled: false,
          source,
          reason:
            this.apiSurface === 'chat-completions'
              ? getOpenAIChatCompletionsNativeWebReason('fetch')
              : 'OpenAI provider exposes hosted web search only.',
        },
      },
    };
  }

  override validateConfig(): boolean {
    return !!this.client && !!this.options;
  }

  protected override validateMessages(messages: TUniversalMessage[]): void {
    super.validateMessages(messages);

    for (const message of messages) {
      if (message.role === 'assistant') {
        const assistantMsg = message as IAssistantMessage;
        if (
          assistantMsg.toolCalls &&
          assistantMsg.toolCalls.length > 0 &&
          assistantMsg.content === ''
        ) {
          continue;
        }
      }
    }
  }
}

function resolveApiSurface(options: IOpenAIProviderOptions): TOpenAIApiSurface {
  if (options.apiSurface !== undefined) {
    return options.apiSurface;
  }
  return options.baseURL ? 'chat-completions' : 'responses';
}

function getOpenAIChatCompletionsNativeWebReason(toolKind: 'search' | 'fetch'): string {
  return `OpenAI-compatible Chat Completions endpoints support declared function tools, not provider-native web ${toolKind}.`;
}

/**
 * Hosted web search runs only on OpenAI's own Responses API, so it is offered on the vendor endpoint
 * with that surface and nowhere else.
 */
function describeWebSearch(
  apiSurface: TOpenAIApiSurface,
  options: IOpenAIProviderOptions,
  source: string,
): IProviderNativeWebToolCapability {
  if (apiSurface === 'chat-completions') {
    return {
      supported: false,
      enabled: false,
      source,
      reason: getOpenAIChatCompletionsNativeWebReason('search'),
    };
  }
  if (options.baseURL !== undefined) {
    return {
      supported: false,
      enabled: false,
      source,
      reason: "Hosted web search runs only on OpenAI's own endpoint, not a custom baseURL.",
    };
  }
  if (options.nativeWebTools?.webSearch !== true) {
    return {
      supported: true,
      enabled: false,
      source,
      reason: 'Set the provider profile option nativeWebTools.webSearch to true.',
    };
  }
  const model = options.defaultModel;
  if (model !== undefined && !modelOffersWebSearch(model)) {
    return {
      supported: true,
      enabled: false,
      source,
      reason: `Model ${model} does not offer web search; requests go without it.`,
    };
  }
  return { supported: true, enabled: true, source };
}

function validateOpenAIProviderNativeWebTools(
  apiSurface: TOpenAIApiSurface,
  options: IOpenAIProviderOptions,
): void {
  if (options.nativeWebTools?.webFetch === true) {
    throw new Error('Provider openai does not support native web fetch.');
  }
  if (
    options.nativeWebTools?.webSearch === true &&
    (apiSurface !== 'responses' || options.baseURL !== undefined)
  ) {
    throw new Error(
      `Provider openai hosted web search runs only on OpenAI's own Responses API, not on apiSurface ${apiSurface}${options.baseURL !== undefined ? ' with a custom baseURL' : ''}.`,
    );
  }
}
