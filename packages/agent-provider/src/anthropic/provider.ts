import Anthropic from '@anthropic-ai/sdk';
import {
  AbstractAIProvider,
  ConfigurationError,
  createModelEffortOutcome,
  getIncompatibleCredentialMessage,
  PERMISSIVE_TOOL_SCHEMA_PROFILE,
  requireTimerLimit,
  resolveModelEffort,
  traceHeadersFor,
  ValidationError,
} from '@robota-sdk/agent-core';

import { ANTHROPIC_API_KEY_REQUIREMENT } from './api-key-requirement.js';
import { cachedSystem, withTailBreakpoint } from './cache-breakpoints';
import { ANTHROPIC_CAPABILITY_TABLE } from './capability-table';
import { rethrowAnthropicError, withAnthropicStreamErrors } from './errors';
import {
  convertToAnthropicFormat,
  convertToolsToAnthropicFormat,
  toAnthropicToolChoice,
} from './message-converter';
import { ANTHROPIC_TABLES } from './models.js';
import { buildOutputConfig } from './output-schema.js';
import { anthropicProviderCapabilities } from './provider-capabilities';
import { awaitWithRequestId } from './provider-request-id';
import {
  anthropicRequestOptions,
  streamAndAssemble,
  toUniversalStreamChunks,
} from './streaming-handler';

import { AnthropicUsageTracker } from './usage';

import type { IAnthropicProviderOptions } from './types';
import type { IAnthropicCallEvidence } from './streaming-handler';
import type {
  IProviderCapabilityTable,
  IProviderCapabilities,
  IProviderModelEffortTable,
  IProviderModelLimitsTable,
  IProviderModelPriceTable,
  IToolSchemaProjectionProfile,
  TUniversalMessage,
  IChatOptions,
  TTextDeltaCallback,
} from '@robota-sdk/agent-core';

/** The origin whose model tables this adapter publishes; any other endpoint is a gateway or a stand-in. */
const ANTHROPIC_VENDOR_ORIGIN = 'https://api.anthropic.com';

function assertCompatibleCredential(value: string): void {
  const message = getIncompatibleCredentialMessage(ANTHROPIC_API_KEY_REQUIREMENT, value);
  if (message) throw new ConfigurationError(message);
}

/**
 * Anthropic provider implementation for the agent runtime
 *
 * IMPORTANT PROVIDER-SPECIFIC RULES:
 * 1. This provider MUST extend BaseAIProvider from @robota-sdk/agent-core
 * 2. Content handling for Anthropic API:
 *    - When tool_calls are present: content MUST be null (not empty string)
 *    - For regular assistant messages: content should be a string
 * 3. Use override keyword for all methods inherited from BaseAIProvider
 * 4. Provider-specific API behavior should be documented here
 *
 * @public
 */
export class AnthropicProvider extends AbstractAIProvider {
  override readonly name = 'anthropic';
  override readonly version = '1.0.0';

  private readonly client?: Anthropic;
  private readonly options: IAnthropicProviderOptions;

  /**
   * When true, Anthropic server tools (web_search) are included in every request.
   * The server executes these tools internally — no local tool registration needed. Fixed at
   * construction (`enableWebTools` option): whoever builds the provider decides, nothing flips it.
   */
  readonly enableWebTools: boolean;

  /**
   * Optional callback for text deltas during streaming.
   * Set by the consumer (e.g., Session) to receive real-time text chunks.
   * When set, chat() uses streaming internally while still returning
   * the complete assembled message.
   */
  onTextDelta?: TTextDeltaCallback;

  /** Callback when a server tool (web_search etc.) is invoked by the API */
  onServerToolUse?: (toolName: string, input: Record<string, string>) => void;

  constructor(options: IAnthropicProviderOptions) {
    super(undefined, options.models);
    if (options.timeout !== undefined) requireTimerLimit('timeout', options.timeout);
    this.options = options;
    this.enableWebTools = options.enableWebTools === true;

    // Set executor if provided
    if (options.executor) {
      this.executor = options.executor;
    }

    // Only create client if not using executor
    if (!this.executor) {
      // Create client from apiKey if not provided.
      if (options.client) {
        this.client = options.client;
      } else if (options.apiKey) {
        assertCompatibleCredential(options.apiKey);
        this.client = new Anthropic({
          apiKey: options.apiKey,
          ...(options.timeout !== undefined && { timeout: options.timeout }),
          ...(options.baseURL && { baseURL: options.baseURL }),
        });
        // The SDK can add an environment-sourced bearer token alongside the explicit API key.
        if (this.client.authToken) assertCompatibleCredential(this.client.authToken);
      } else {
        throw new ConfigurationError('Either Anthropic client, apiKey, or executor is required');
      }
    }
  }

  /**
   * Generate response using TUniversalMessage
   */
  override async chat(
    messages: TUniversalMessage[],
    options?: IChatOptions,
  ): Promise<TUniversalMessage> {
    this.validateMessages(messages);
    this.validateNativeWebTools(options?.nativeWebTools);
    const resolvedOptions = this.resolveEffortOptions(this.withDefaultModel(options));

    // Use executor when configured; otherwise use direct execution
    if (this.executor) {
      const result = await this.executeViaExecutorOrDirect(messages, resolvedOptions);
      if (result.modelEffortOutcome === undefined) {
        this.publishModelEffortOutcome(resolvedOptions, 'opaque-executor');
      }
      return result.message;
    }

    // Direct execution with Anthropic client
    if (!this.client) {
      throw new Error(
        'Anthropic client not available. Either provide a client/apiKey or use an executor.',
      );
    }

    // Separate system messages for the Anthropic system parameter
    const systemMessages = messages.filter((m) => m.role === 'system');
    const nonSystemMessages = messages.filter((m) => m.role !== 'system');
    const anthropicMessages = convertToAnthropicFormat(nonSystemMessages);
    const systemPrompt = systemMessages.map((m) => m.content || '').join('\n\n') || undefined;

    if (!resolvedOptions?.model) {
      throw new Error(
        'Model is required in chat options. Please specify a model in defaultModel configuration.',
      );
    }

    const projectedTools = this.projectTools(resolvedOptions?.tools, resolvedOptions.model);
    const functionTools = projectedTools ? convertToolsToAnthropicFormat(projectedTools) : [];
    const serverTools: Anthropic.Messages.ToolUnion[] = this.includesServerWebSearch(
      resolvedOptions,
    )
      ? [{ type: 'web_search_20250305' as const, name: 'web_search' }]
      : [];
    const allTools: Anthropic.Messages.ToolUnion[] = [...functionTools, ...serverTools];

    // Prompt-cache breakpoints go only to the vendor endpoint: a gateway's accepted request fields
    // are not the vendor's, and a rejected marker would fail a call that works without it.
    const cache = this.servesVendorEndpoint();
    const baseParams: Anthropic.MessageCreateParamsNonStreaming = {
      model: resolvedOptions.model,
      messages: cache ? withTailBreakpoint(anthropicMessages) : anthropicMessages,
      max_tokens: this.resolveMaxTokens(resolvedOptions.model, resolvedOptions.maxTokens),
      ...(systemPrompt && {
        system: cache && systemPrompt.trim().length > 0 ? cachedSystem(systemPrompt) : systemPrompt,
      }),
      ...(resolvedOptions.temperature !== undefined && {
        temperature: resolvedOptions.temperature,
      }),
      ...(allTools.length > 0 && { tools: allTools }),
      ...(allTools.length > 0 &&
        resolvedOptions.toolChoice !== undefined && {
          tool_choice: toAnthropicToolChoice(resolvedOptions.toolChoice),
        }),
      ...buildOutputConfig(resolvedOptions),
    };

    // Always use streaming to avoid Anthropic SDK's 10-minute non-streaming timeout.
    // When no onTextDelta callback is available, use a no-op to silently assemble the response.
    const textDeltaCb = resolvedOptions.onTextDelta ?? this.onTextDelta ?? (() => {});
    try {
      const { message, evidence } = await streamAndAssemble(
        this.client,
        baseParams,
        textDeltaCb,
        this.onServerToolUse,
        resolvedOptions.signal,
        resolvedOptions.onProviderNativeRawPayload,
        this.traceRequestHeaders(resolvedOptions),
        resolvedOptions.onConnectionActivity,
      );
      this.publishModelEffortOutcome(resolvedOptions);
      this.stateCall(resolvedOptions, evidence);
      return message;
    } catch (error) {
      rethrowAnthropicError(error);
    }
  }

  /**
   * Generate streaming response using TUniversalMessage
   */
  override async *chatStream(
    messages: TUniversalMessage[],
    options?: IChatOptions,
  ): AsyncIterable<TUniversalMessage> {
    this.validateMessages(messages);
    this.validateNativeWebTools(options?.nativeWebTools);
    const resolvedOptions = this.resolveEffortOptions(this.withDefaultModel(options));

    // Use executor when configured; otherwise use direct execution
    if (this.executor) {
      let executorOutcomeSeen = false;
      for await (const event of this.executeStreamViaExecutorOrDirect(messages, resolvedOptions)) {
        if (event.kind === 'message') {
          yield event.message;
        } else {
          executorOutcomeSeen = event.modelEffortOutcome !== undefined;
        }
      }
      if (!executorOutcomeSeen) {
        this.publishModelEffortOutcome(resolvedOptions, 'opaque-executor');
      }
      return;
    }

    // Direct execution with Anthropic client
    if (!this.client) {
      throw new Error(
        'Anthropic client not available. Either provide a client/apiKey or use an executor.',
      );
    }

    const anthropicMessages = convertToAnthropicFormat(messages);

    if (!resolvedOptions?.model) {
      throw new Error(
        'Model is required in chat options. Please specify a model in defaultModel configuration.',
      );
    }

    const requestParams: Anthropic.MessageCreateParamsStreaming = {
      model: resolvedOptions.model,
      messages: anthropicMessages,
      max_tokens: this.resolveMaxTokens(resolvedOptions.model, resolvedOptions.maxTokens),
      stream: true,
      ...buildOutputConfig(resolvedOptions),
    };

    if (resolvedOptions.temperature !== undefined) {
      requestParams.temperature = resolvedOptions.temperature;
    }

    const projectedTools = this.projectTools(resolvedOptions.tools, resolvedOptions.model);
    const functionTools = projectedTools ? convertToolsToAnthropicFormat(projectedTools) : [];
    const serverTools: Anthropic.Messages.ToolUnion[] = this.includesServerWebSearch(
      resolvedOptions,
    )
      ? [{ type: 'web_search_20250305' as const, name: 'web_search' }]
      : [];
    const allTools: Anthropic.Messages.ToolUnion[] = [...functionTools, ...serverTools];

    if (allTools.length > 0) {
      requestParams.tools = allTools;
      if (resolvedOptions.toolChoice !== undefined) {
        requestParams.tool_choice = toAnthropicToolChoice(resolvedOptions.toolChoice);
      }
    }

    resolvedOptions.onProviderNativeRawPayload?.({
      provider: 'anthropic',
      apiSurface: 'anthropic-messages',
      payloadKind: 'request',
      payload: requestParams,
    });
    let stream: AsyncIterable<Anthropic.MessageStreamEvent>;
    let requestId: string | undefined;
    try {
      const requestOptions = anthropicRequestOptions(
        resolvedOptions.signal,
        this.traceRequestHeaders(resolvedOptions),
        resolvedOptions.onConnectionActivity,
      );
      const awaited = await awaitWithRequestId(
        requestOptions
          ? this.client.messages.create(requestParams, requestOptions)
          : this.client.messages.create(requestParams),
      );
      stream = awaited.data;
      requestId = awaited.requestId;
    } catch (streamError) {
      rethrowAnthropicError(streamError);
    }

    const tracker = new AnthropicUsageTracker();
    let sequence = 0;
    for await (const chunk of withAnthropicStreamErrors(stream)) {
      tracker.observe(chunk);
      resolvedOptions.onProviderNativeRawPayload?.({
        provider: 'anthropic',
        apiSurface: 'anthropic-messages',
        payloadKind: 'stream_event',
        sequence,
        payload: chunk,
      });
      sequence++;
      for (const universalChunk of toUniversalStreamChunks(chunk)) {
        yield universalChunk;
      }
    }
    this.publishModelEffortOutcome(resolvedOptions);
    this.stateCall(resolvedOptions, {
      usage: tracker.stated(resolvedOptions.signal?.aborted === true),
      units: tracker.units(),
      requestId,
    });
  }

  /** State the answered call once: the endpoint's own counts and request ID, and the cost they imply. */
  private stateCall(options: IChatOptions, evidence: IAnthropicCallEvidence): void {
    options.onSettlement?.({
      ...(evidence.usage !== undefined && { usage: evidence.usage }),
      cost: this.estimatedCost(options.model, evidence.usage, evidence.units),
      ...(evidence.requestId !== undefined && { requestId: evidence.requestId }),
    });
  }

  /** What THIS vendor's models can do, per model. */
  capabilityTable(): IProviderCapabilityTable {
    return ANTHROPIC_CAPABILITY_TABLE;
  }

  /** Facts the vendor published are the model's own, so they answer on any endpoint. */
  protected override limitsTable(): IProviderModelLimitsTable | undefined {
    return ANTHROPIC_TABLES.limits;
  }

  protected override priceTable(): IProviderModelPriceTable | undefined {
    return ANTHROPIC_TABLES.price;
  }

  /**
   * True only with no executor and a client whose effective base URL is the vendor origin. The SDK has
   * already applied a constructor option or `ANTHROPIC_BASE_URL`, so an environment-redirected URL, an
   * executor and an injected client whose base URL cannot be read are all non-vendor endpoints.
   */
  protected override servesVendorEndpoint(): boolean {
    if (this.executor) return false;
    return this.effectiveBaseUrl()?.replace(/\/$/, '') === ANTHROPIC_VENDOR_ORIGIN;
  }

  override effortTable(): IProviderModelEffortTable | undefined {
    return this.servesVendorEndpoint() ? ANTHROPIC_TABLES.effort : undefined;
  }

  /** A gateway, an executor or an unreadable client gives guarantees that are not the vendor's. */
  endpointIsVendorDefault(): boolean {
    return this.servesVendorEndpoint();
  }

  /** The request's limit, else the model's published output limit; never a guessed default. */
  private resolveMaxTokens(model: string, requested: number | undefined): number {
    const maxOutput = requested || this.modelLimits(model)?.maxOutput;
    if (maxOutput === undefined) {
      throw new ConfigurationError(
        `Anthropic model ${model} has no known maximum output; set maxTokens on the request or state the model's maxOutput in options.models`,
      );
    }
    return maxOutput;
  }

  /**
   * The client's own base URL is the origin every request goes to (the SDK has already applied a
   * constructor option or `ANTHROPIC_BASE_URL`). An executor sends elsewhere, and an injected client
   * whose base URL cannot be read gives no origin to compare, so neither can propagate.
   */
  canPropagateTraceContext(): boolean {
    return !this.executor && this.effectiveBaseUrl() !== undefined;
  }

  private effectiveBaseUrl(): string | undefined {
    const baseURL: unknown = (this.client as { baseURL?: unknown } | undefined)?.baseURL;
    return typeof baseURL === 'string' && baseURL.length > 0 ? baseURL : undefined;
  }

  private traceRequestHeaders(options: IChatOptions | undefined): Readonly<Record<string, string>> {
    if (!this.canPropagateTraceContext()) return {};
    return traceHeadersFor(this.effectiveBaseUrl(), options?.outboundTraceContext);
  }

  /** The call's options with the configured default model filled in when the call names none. */
  private withDefaultModel(options: IChatOptions | undefined): IChatOptions | undefined {
    const defaultModel = this.options.defaultModel;
    if (options?.model !== undefined || defaultModel === undefined) return options;
    return { ...options, model: defaultModel };
  }

  private resolveEffortOptions(options: IChatOptions | undefined): IChatOptions | undefined {
    if (options?.effort === undefined || options.effortResolution !== undefined) return options;
    if (options.model === undefined) return options;
    return {
      ...options,
      effortResolution: resolveModelEffort(this.effortTable(), options.model, options.effort),
    };
  }

  private publishModelEffortOutcome(
    options: IChatOptions | undefined,
    opaqueReason?: string,
  ): void {
    const resolution = options?.effortResolution;
    const observer = options?.onModelEffortOutcome;
    if (resolution === undefined || observer === undefined) return;

    const nativeControl =
      opaqueReason !== undefined
        ? { state: 'omitted' as const, reason: opaqueReason }
        : resolution.effective !== null && resolution.disposition !== 'model-default'
          ? { state: 'sent' as const, id: 'output_config.effort' }
          : {
              state: 'omitted' as const,
              reason:
                resolution.disposition === 'model-default'
                  ? 'provider-default-selection'
                  : 'model-effort-not-applied',
            };
    const providerDispatch =
      opaqueReason !== undefined
        ? { state: 'not-dispatched' as const, reason: opaqueReason }
        : { state: 'sent' as const };
    try {
      observer(createModelEffortOutcome(resolution, { nativeControl, providerDispatch }));
    } catch (error) {
      this.logger.warn('Model-effort outcome observer failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  override supportsTools(): boolean {
    return true;
  }

  override getCapabilities(): IProviderCapabilities {
    return anthropicProviderCapabilities(this.enableWebTools);
  }

  /**
   * Server web search rides along on a request that may use tools, unless the request withholds it:
   * a caller whose tools a policy restricts cannot let a server tool the policy never sees through.
   */
  private includesServerWebSearch(options: IChatOptions | undefined): boolean {
    return (
      this.enableWebTools &&
      options?.toolChoice !== 'none' &&
      options?.nativeWebTools?.webSearch !== false
    );
  }

  override validateConfig(): boolean {
    return !!this.client && !!this.options && !!this.options.apiKey;
  }

  /**
   * Anthropic accepts standard JSON Schema with an `object` root — the permissive profile.
   */
  protected override projectionProfile(): IToolSchemaProjectionProfile | undefined {
    return { ...PERMISSIVE_TOOL_SCHEMA_PROFILE, providerName: 'anthropic' };
  }

  override async dispose(): Promise<void> {
    // Anthropic client doesn't need explicit cleanup
  }

  /**
   * Validate TUniversalMessage array
   */
  protected override validateMessages(messages: TUniversalMessage[]): void {
    if (!Array.isArray(messages)) {
      throw new ValidationError('Messages must be an array', 'messages');
    }

    if (messages.length === 0) {
      throw new ValidationError('Messages array cannot be empty', 'messages');
    }

    for (const message of messages) {
      if (!message.role || !['user', 'assistant', 'system', 'tool'].includes(message.role)) {
        throw new ValidationError(`Invalid message role: ${message.role}`, 'role');
      }
    }
  }
}
