import {
  AbstractAIProvider,
  ConfigurationError,
  PERMISSIVE_TOOL_SCHEMA_PROFILE,
  requireTimerLimit,
  SilentLogger,
  toProviderError,
  traceHeadersFor,
} from '@robota-sdk/agent-core';

import { isOnEndpoint, readClientBaseUrl } from './call-billing';
import { completeOpenAICompatibleChat, streamOpenAICompatibleChat } from './chat-call';
import { parseExtraBody } from './extra-body';
import { parseParallelToolCalls } from './parallel-tool-policy';
import { buildOpenAICompatibleRequestParams } from './request-builder';

import type { IOpenAICompatibleCharge } from './call-billing';
import type { IOpenAICompatibleChatCall, TOpenAICompatibleChunkNormalizer } from './chat-call';
import type { TOpenAICompatibleExtraBody } from './extra-body';
import type { IOpenAICompatibleReplyProjection } from './reply-projection';
import type { TSharedOpenAICompatibleRequestParams } from './request-builder';
import type {
  IChatOptions,
  IExecutor,
  ILogger,
  IProviderCapabilities,
  IProviderCapabilityTable,
  IToolSchemaProjectionProfile,
  TStatedModels,
  TToolSchemaProjectionProfileBase,
  TTextDeltaCallback,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

/** What one provider of the OpenAI wire protocol states about itself; the base invents none of it. */
export interface IOpenAICompatibleProviderSpec {
  /** `IAIProvider.name`, the definition type, and the id on raw-payload events and typed errors. */
  readonly name: string;
  /** The provider's spelling in failure text. */
  readonly label: string;
  /**
   * The provider's own published base URLs; the first is the client default. Absent: the provider
   * has no endpoint of its own.
   */
  readonly endpoints?: readonly string[];
  /** Its endpoint forwards to other vendors' models. */
  readonly forwardsToOtherVendors?: boolean;
  readonly capabilities: IProviderCapabilities;
  readonly capabilityTable?: IProviderCapabilityTable;
  /** Tool-schema wire constraints; core's permissive profile when absent. */
  readonly toolSchema?: TToolSchemaProjectionProfileBase;
  /** Whether a structured-output field is sent only for a model that declares it. Default `declared-only`. */
  readonly structuredOutput?: 'declared-only' | 'as-asked';
  /** Ask a streamed call for its terminal usage chunk. */
  readonly streamUsage?: boolean;
  /**
   * The provider's own cost reading for calls its endpoints answered; meaningful only with
   * `endpoints`. See the cost rule in `call-billing.ts`. A provider with none states its cost as
   * unknown (`no-rate`).
   */
  readonly charge?: IOpenAICompatibleCharge;
  /**
   * Folds a vendor's own streamed chunk shape into the standard one (for example usage carried in a
   * vendor field). It runs after the charge and raw-payload observers, so they still see the wire frame.
   */
  readonly normalizeChunk?: TOpenAICompatibleChunkNormalizer;
  /**
   * Projects reply text the provider's servers return in text forms (reasoning, tool calls) into
   * proper messages. It runs after the charge and raw-payload observers; usage and the request id
   * belong to the call's statement, not to the reply.
   */
  readonly replyProjection?: IOpenAICompatibleReplyProjection;
}

export interface IOpenAICompatibleProviderOptions {
  apiKey?: string;
  baseURL?: string;
  /**
   * Request timeout of the client in milliseconds, from 1 to 2147483647; anything else is refused
   * when the provider is made. Default: the client's own.
   */
  timeout?: number;
  defaultModel?: string;
  client?: OpenAI;
  executor?: IExecutor;
  logger?: ILogger;
  /**
   * JSON fields sent as top-level fields of every request, below every field the provider writes.
   * Copied at construction; fields the provider manages and non-JSON values are rejected, and it
   * cannot be used with an executor.
   */
  extraBody?: TOpenAICompatibleExtraBody;
  /** The parallel tool-call policy sent with tools; it cannot be used with an executor. */
  parallelToolCalls?: boolean;
  /** Limits and prices stated for models, by model ID; a stated member wins over the provider's own table. */
  models?: TStatedModels;
}

/**
 * A provider of the OpenAI wire protocol: the spec says what it is, the shared call makes its
 * Chat Completions requests. A subclass adds only request fields (`extendRequest`).
 */
export class OpenAICompatibleProvider extends AbstractAIProvider {
  override readonly name: string;
  override readonly version = '1.0.0';

  private readonly client?: OpenAI;
  private readonly spec: IOpenAICompatibleProviderSpec;
  private readonly options: IOpenAICompatibleProviderOptions;
  private readonly extraBody: TOpenAICompatibleExtraBody | undefined;
  private readonly parallelToolCalls: boolean | undefined;

  onTextDelta?: TTextDeltaCallback;
  /** Defined only when the spec names endpoints. */
  endpointIsVendorDefault?: () => boolean;
  /** Defined only when the spec declares a table. */
  capabilityTable?: () => IProviderCapabilityTable;

  constructor(
    spec: IOpenAICompatibleProviderSpec,
    options: IOpenAICompatibleProviderOptions,
    createClient: (init: { apiKey: string; baseURL?: string; timeout?: number }) => OpenAI,
  ) {
    super(options.logger || SilentLogger, options.models);
    if (options.timeout !== undefined) requireTimerLimit('timeout', options.timeout);
    this.spec = spec;
    this.name = spec.name;
    this.options = options;
    this.extraBody = parseExtraBody(options.extraBody);
    this.parallelToolCalls = parseParallelToolCalls(options.parallelToolCalls);

    if (options.executor) {
      if (this.extraBody !== undefined || this.parallelToolCalls !== undefined) {
        throw new ConfigurationError(
          `${spec.label} extraBody and parallelToolCalls cannot be used with an executor`,
        );
      }
      this.executor = options.executor;
    }

    if (!this.executor) {
      if (options.client) {
        this.client = options.client;
      } else if (options.apiKey) {
        const baseURL = options.baseURL ?? spec.endpoints?.[0];
        this.client = createClient({
          apiKey: options.apiKey,
          ...(baseURL !== undefined && { baseURL }),
          ...(options.timeout !== undefined && { timeout: options.timeout }),
        });
      } else {
        throw new ConfigurationError(
          `Either ${spec.label} client, apiKey, or executor is required`,
        );
      }
    }

    if (spec.endpoints) {
      this.endpointIsVendorDefault = () =>
        this.servesVendorEndpoint() && !spec.forwardsToOtherVendors;
    }
    const table = spec.capabilityTable;
    if (table) {
      this.capabilityTable = () => table;
    }
  }

  override async chat(
    messages: TUniversalMessage[],
    options?: IChatOptions,
  ): Promise<TUniversalMessage> {
    this.validateMessages(messages);
    this.validateNativeWebTools(options?.nativeWebTools);

    if (this.executor) {
      try {
        return (await this.executeViaExecutorOrDirect(messages, options)).message;
      } catch (error) {
        this.logger.error(
          `${this.spec.label} Provider executor chat error:`,
          error instanceof Error ? error.message : String(error),
        );
        throw error;
      }
    }

    const client = this.getClient();
    let request: IOpenAICompatibleChatCall['request'];
    try {
      request = this.buildRequest(messages, options);
    } catch (error) {
      throw toProviderError(error, this.name, `${this.spec.label} chat failed`);
    }
    return completeOpenAICompatibleChat(this.chatCall(client, request, options));
  }

  override async *chatStream(
    messages: TUniversalMessage[],
    options?: IChatOptions,
  ): AsyncIterable<TUniversalMessage> {
    this.validateMessages(messages);
    this.validateNativeWebTools(options?.nativeWebTools);

    if (this.executor) {
      try {
        for await (const event of this.executeStreamViaExecutorOrDirect(messages, options)) {
          if (event.kind === 'message') yield event.message;
        }
        return;
      } catch (error) {
        this.logger.error(
          `${this.spec.label} Provider executor stream error:`,
          error instanceof Error ? error.message : String(error),
        );
        throw error;
      }
    }

    const client = this.getClient();
    let request: IOpenAICompatibleChatCall['request'];
    try {
      request = this.buildRequest(messages, options);
    } catch (error) {
      throw toProviderError(error, this.name, `${this.spec.label} stream failed`);
    }
    yield* streamOpenAICompatibleChat(this.chatCall(client, request, options));
  }

  override getCapabilities(): IProviderCapabilities {
    return this.spec.capabilities;
  }

  /**
   * The client's own base URL is the origin every request goes to (the SDK has already applied a
   * constructor option or the spec's first endpoint). An executor sends elsewhere, and an injected
   * client whose base URL cannot be read gives no origin to compare, so neither can propagate.
   */
  canPropagateTraceContext(): boolean {
    return !this.executor && this.effectiveBaseUrl() !== undefined;
  }

  /**
   * Compared against the endpoints the provider publishes rather than merely checked for presence:
   * passing the vendor's own URL explicitly is not a gateway, and a client pointed anywhere else is.
   */
  protected override servesVendorEndpoint(): boolean {
    const endpoints = this.spec.endpoints;
    const effective = this.executor ? undefined : this.effectiveBaseUrl();
    return endpoints !== undefined && isOnEndpoint(effective, endpoints);
  }

  /** Vendor request fields; the default adds none. */
  protected extendRequest(
    request: TSharedOpenAICompatibleRequestParams & Record<string, unknown>,
    options: IChatOptions | undefined,
  ): TSharedOpenAICompatibleRequestParams & Record<string, unknown> {
    void options;
    return request;
  }

  override validateConfig(): boolean {
    return !!this.client && !!this.options;
  }

  override async dispose(): Promise<void> {
    // OpenAI-compatible clients do not need explicit cleanup.
  }

  protected override projectionProfile(): IToolSchemaProjectionProfile | undefined {
    return {
      ...(this.spec.toolSchema ?? PERMISSIVE_TOOL_SCHEMA_PROFILE),
      providerName: this.spec.name,
    };
  }

  /**
   * Project `options.tools` before the shared request builder reaches them; `options.tools` itself
   * is never mutated.
   */
  protected projectChatOptions(options: IChatOptions | undefined): IChatOptions | undefined {
    if (!options?.tools) {
      return options;
    }
    const model = options.model ?? this.options.defaultModel ?? '';
    const projected = this.projectTools(options.tools, model);
    return { ...options, tools: projected && projected.length > 0 ? projected : undefined };
  }

  private buildRequest(
    messages: TUniversalMessage[],
    options: IChatOptions | undefined,
  ): IOpenAICompatibleChatCall['request'] {
    this.validateTools(options?.tools);

    return this.extendRequest(
      buildOpenAICompatibleRequestParams({
        messages,
        options: this.projectChatOptions(options),
        defaultModel: this.options.defaultModel,
        capabilityTable: this.spec.capabilityTable,
        structuredOutput: this.spec.structuredOutput,
        extraBody: this.extraBody,
        parallelToolCalls: this.parallelToolCalls,
      }),
      options,
    );
  }

  private chatCall(
    client: OpenAI,
    request: IOpenAICompatibleChatCall['request'],
    options: IChatOptions | undefined,
  ): IOpenAICompatibleChatCall {
    return {
      client,
      provider: this.name,
      label: this.spec.label,
      request,
      streamUsage: this.spec.streamUsage,
      ...(this.spec.normalizeChunk && { normalizeChunk: this.spec.normalizeChunk }),
      ...(this.spec.replyProjection && { replyProjection: this.spec.replyProjection }),
      chatOptions: options,
      onTextDelta: this.onTextDelta,
      requestHeaders: this.traceRequestHeaders(options),
      logger: this.logger,
      ...(this.spec.endpoints &&
        this.spec.charge && {
          billing: { endpoints: this.spec.endpoints, charge: this.spec.charge },
        }),
    };
  }

  private effectiveBaseUrl(): string | undefined {
    return readClientBaseUrl(this.client);
  }

  private traceRequestHeaders(options: IChatOptions | undefined): Readonly<Record<string, string>> {
    if (!this.canPropagateTraceContext()) return {};
    return traceHeadersFor(this.effectiveBaseUrl(), options?.outboundTraceContext);
  }

  private getClient(): OpenAI {
    if (!this.client) {
      throw new Error(
        `${this.spec.label} client not available. Either provide a client/apiKey or use an executor.`,
      );
    }

    return this.client;
  }
}
