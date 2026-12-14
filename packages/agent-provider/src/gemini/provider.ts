import { GoogleGenAI } from '@google/genai';
import {
  AbstractAIProvider,
  createModelEffortOutcome,
  PERMISSIVE_TOOL_SCHEMA_PROFILE,
  toProviderError,
  traceHeadersFor,
  randomId,
} from '@robota-sdk/agent-core';

import { GEMINI_CAPABILITY_TABLE } from './capability-table';
import { executeDirect, executeDirectStream } from './execution-helpers';
import { geminiProviderCapabilities } from './google-search';
import { mapImageInputSourceToPart } from './image-operations';
import { runImageRequest } from './image-request';
import { resolveGeminiEffortOptions, withGeminiTextDeltaCallback } from './model-effort';
import { registerGeminiModelPrices } from './model-prices.js';
import { GEMINI_TABLES } from './models.js';

import type { IGeminiCallWire } from './execution-helpers';
import type { IGeminiProviderOptions } from './types';
import type {
  IProviderCapabilities,
  IProviderCapabilityTable,
  IProviderModelEffortTable,
  IProviderModelLimitsTable,
  IProviderModelPriceTable,
  TUniversalMessage,
  IChatOptions,
  TTextDeltaCallback,
  TUniversalMessagePart,
  IImageGenerationProvider,
  IImageGenerationRequest,
  IImageEditRequest,
  IImageComposeRequest,
  IImageGenerationResult,
  IToolSchemaProjectionProfile,
  TProviderMediaResult,
} from '@robota-sdk/agent-core';

const GEMINI_API_ORIGIN = 'https://generativelanguage.googleapis.com';

/** The SDK's resolved base URL when it exposes one; undefined when it does not. */
function readGeminiClientBaseUrl(client: GoogleGenAI): string | undefined {
  const apiClient = (client as unknown as { apiClient?: { getBaseUrl?: () => unknown } }).apiClient;
  try {
    const value = apiClient?.getBaseUrl?.();
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the client was given a base URL instead of the SDK default — by an option, or by the SDK's
 * own `GOOGLE_GEMINI_BASE_URL` override, which it applies to the client it constructs.
 */
function hasGeminiBaseUrlOverride(client: GoogleGenAI): boolean {
  const own = (client as unknown as { httpOptions?: { baseUrl?: unknown } }).httpOptions?.baseUrl;
  return typeof own === 'string' && own.length > 0;
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/**
 * Gemini provider implementation for the agent runtime
 *
 * IMPORTANT PROVIDER-SPECIFIC RULES:
 * 1. This provider MUST extend BaseAIProvider from @robota-sdk/agent-core
 * 2. Content handling for Google Gemini API:
 *    - Function calls can have content (text) along with function calls
 *    - Content can be empty string or actual text, NOT null
 * 3. Use override keyword for all methods inherited from BaseAIProvider
 * 4. Provider-specific API behavior should be documented here
 *
 * @public
 */
export class GeminiProvider extends AbstractAIProvider implements IImageGenerationProvider {
  override readonly name: string = 'gemini';
  override readonly version = '1.0.0';
  public onTextDelta?: TTextDeltaCallback;

  /**
   * When true, Google Search joins every request that can carry it. Fixed at construction
   * (`enableWebTools` option): whoever builds the provider decides, nothing flips it.
   */
  readonly enableWebTools: boolean;

  private readonly client?: GoogleGenAI;
  private readonly options: IGeminiProviderOptions;

  constructor(options: IGeminiProviderOptions) {
    super(undefined, options.models);
    registerGeminiModelPrices();
    this.options = options;
    this.enableWebTools = options.enableWebTools === true;

    if (options.executor) {
      this.executor = options.executor;
    }

    if (!this.executor) {
      this.client = new GoogleGenAI({ apiKey: options.apiKey });
    }
  }

  /** Generate response using TUniversalMessage */
  override async chat(
    messages: TUniversalMessage[],
    options?: IChatOptions,
  ): Promise<TUniversalMessage> {
    this.validateMessages(messages);
    this.validateNativeWebTools(options?.nativeWebTools);
    const resolvedOptions = resolveGeminiEffortOptions(
      options,
      this.options.defaultModel,
      this.effortTable(),
    );

    if (this.executor) {
      try {
        const result = await this.executeViaExecutorOrDirect(messages, resolvedOptions);
        if (result.modelEffortOutcome === undefined) {
          this.publishModelEffortOutcome(resolvedOptions, 'opaque-executor');
        }
        return result.message;
      } catch (error) {
        this.logger.error(
          'Gemini Provider executor chat error:',
          error instanceof Error ? error.message : String(error),
        );
        throw error;
      }
    }

    if (!this.client) {
      throw new Error('Google client not available. Either provide apiKey or use an executor.');
    }

    try {
      const response = await executeDirect(
        this.client,
        this.options,
        messages,
        withGeminiTextDeltaCallback(this.projectChatOptions(resolvedOptions), this.onTextDelta),
        this.name,
        this.traceRequestHeaders(resolvedOptions),
        (wire) => this.state(options, wire),
      );
      this.publishModelEffortOutcome(resolvedOptions);
      return response;
    } catch (error) {
      throw toProviderError(error, 'gemini', 'Google chat failed');
    }
  }

  /** Generate streaming response using TUniversalMessage */
  override async *chatStream(
    messages: TUniversalMessage[],
    options?: IChatOptions,
  ): AsyncIterable<TUniversalMessage> {
    this.validateMessages(messages);
    this.validateNativeWebTools(options?.nativeWebTools);
    const resolvedOptions = resolveGeminiEffortOptions(
      options,
      this.options.defaultModel,
      this.effortTable(),
    );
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
          this.publishModelEffortOutcome(resolvedOptions, 'opaque-executor');
        }
        return;
      } catch (error) {
        this.logger.error(
          'Gemini Provider executor stream error:',
          error instanceof Error ? error.message : String(error),
        );
        throw error;
      }
    }

    if (!this.client) {
      throw new Error('Google client not available. Either provide apiKey or use an executor.');
    }

    try {
      yield* executeDirectStream(
        this.client,
        this.options,
        messages,
        withGeminiTextDeltaCallback(this.projectChatOptions(resolvedOptions), this.onTextDelta),
        this.name,
        this.traceRequestHeaders(resolvedOptions),
        (wire) => this.state(options, wire),
      );
      this.publishModelEffortOutcome(resolvedOptions);
    } catch (error) {
      throw toProviderError(error, 'gemini', 'Google stream failed');
    }
  }

  /** States one answered request: the endpoint's counts as given, the cost they imply, the response id. */
  private state(options: IChatOptions | undefined, wire: IGeminiCallWire): void {
    options?.onSettlement?.({
      ...(wire.usage !== undefined && { usage: wire.usage }),
      cost: this.estimatedCost(wire.model, wire.usage),
      ...(wire.requestId !== undefined && { requestId: wire.requestId }),
    });
  }

  /**
   * Only the Gemini API's own endpoint, reached through the client this provider built, can carry
   * trace context: an executor sends elsewhere, a base-URL override or Vertex mode sends to an origin
   * this provider does not know, and a base URL the SDK does not let it read cannot be compared. Each
   * of those answers false. Both overrides are read from the client the SDK built, not from the
   * environment, so the answer is what the client will actually do.
   */
  canPropagateTraceContext(): boolean {
    return this.usesVerifiedGeminiEndpoint();
  }

  private usesVerifiedGeminiEndpoint(): boolean {
    if (this.executor || !this.client) return false;
    if ((this.client as { vertexai?: unknown }).vertexai === true) return false;
    if (hasGeminiBaseUrlOverride(this.client)) return false;
    const effective = readGeminiClientBaseUrl(this.client);
    if (effective === undefined || originOf(effective) !== GEMINI_API_ORIGIN) return false;
    return true;
  }

  private traceRequestHeaders(options: IChatOptions | undefined): Readonly<Record<string, string>> {
    if (!this.canPropagateTraceContext()) return {};
    return traceHeadersFor(GEMINI_API_ORIGIN, options?.outboundTraceContext);
  }

  /** Gemini's fixed `Schema` subset can't carry `additionalProperties` — strip + record it. */
  protected override projectionProfile(): IToolSchemaProjectionProfile | undefined {
    return {
      ...PERMISSIVE_TOOL_SCHEMA_PROFILE,
      providerName: 'gemini',
      unknownKeywords: 'strip',
      unsupportedMembers: ['additionalProperties'],
      // The API answers `items: missing field`, including for an `items` of `{}`.
      arraysDeclareItems: true,
    };
  }

  /** Project `options.tools` before `executeDirect`/`executeDirectStream` build the request (`execution-helpers.ts:134-135`). */
  private projectChatOptions(options: IChatOptions | undefined): IChatOptions | undefined {
    if (!options?.tools) return options;
    const model = options.model ?? this.options.defaultModel ?? '';
    const projected = this.projectTools(options.tools, model);
    return { ...options, tools: projected && projected.length > 0 ? projected : undefined };
  }

  /** Generate an image from a text prompt using the Gemini API. */
  public async generateImage(
    request: IImageGenerationRequest,
  ): Promise<TProviderMediaResult<IImageGenerationResult>> {
    if (request.prompt.trim().length === 0) {
      return {
        ok: false,
        error: {
          code: 'PROVIDER_INVALID_REQUEST',
          message: 'Image generation requires a non-empty prompt.',
        },
      };
    }
    if (request.model.trim().length === 0) {
      return {
        ok: false,
        error: {
          code: 'PROVIDER_INVALID_REQUEST',
          message: 'Image generation requires a non-empty model.',
        },
      };
    }

    const message: TUniversalMessage = {
      id: randomId(),
      role: 'user',
      content: request.prompt,
      state: 'complete' as const,
      parts: [{ type: 'text', text: request.prompt }],
      timestamp: new Date(),
    };
    return runImageRequest(this.chat.bind(this), [message], request.model);
  }

  /** Edit an existing image based on a text prompt using the Gemini API. */
  public async editImage(
    request: IImageEditRequest,
  ): Promise<TProviderMediaResult<IImageGenerationResult>> {
    if (request.prompt.trim().length === 0) {
      return {
        ok: false,
        error: {
          code: 'PROVIDER_INVALID_REQUEST',
          message: 'Image edit requires a non-empty prompt.',
        },
      };
    }
    if (request.model.trim().length === 0) {
      return {
        ok: false,
        error: {
          code: 'PROVIDER_INVALID_REQUEST',
          message: 'Image edit requires a non-empty model.',
        },
      };
    }

    const inputPartResult = mapImageInputSourceToPart(request.image);
    if (!inputPartResult.ok) {
      return inputPartResult;
    }

    const message: TUniversalMessage = {
      id: randomId(),
      role: 'user',
      content: request.prompt,
      state: 'complete' as const,
      parts: [inputPartResult.value, { type: 'text', text: request.prompt }],
      timestamp: new Date(),
    };
    return runImageRequest(this.chat.bind(this), [message], request.model);
  }

  /** Compose multiple images together based on a text prompt using the Gemini API. */
  public async composeImage(
    request: IImageComposeRequest,
  ): Promise<TProviderMediaResult<IImageGenerationResult>> {
    if (request.prompt.trim().length === 0) {
      return {
        ok: false,
        error: {
          code: 'PROVIDER_INVALID_REQUEST',
          message: 'Image compose requires a non-empty prompt.',
        },
      };
    }
    if (request.model.trim().length === 0) {
      return {
        ok: false,
        error: {
          code: 'PROVIDER_INVALID_REQUEST',
          message: 'Image compose requires a non-empty model.',
        },
      };
    }
    if (request.images.length < 2) {
      return {
        ok: false,
        error: {
          code: 'PROVIDER_INVALID_REQUEST',
          message: 'Image compose requires at least two input images.',
        },
      };
    }

    const messageParts: TUniversalMessagePart[] = [];
    for (const imageSource of request.images) {
      const mappedPartResult = mapImageInputSourceToPart(imageSource);
      if (!mappedPartResult.ok) {
        return mappedPartResult;
      }
      messageParts.push(mappedPartResult.value);
    }
    messageParts.push({ type: 'text', text: request.prompt });

    const message: TUniversalMessage = {
      id: randomId(),
      role: 'user',
      content: request.prompt,
      state: 'complete' as const,
      parts: messageParts,
      timestamp: new Date(),
    };
    return runImageRequest(this.chat.bind(this), [message], request.model);
  }

  /** What THIS vendor's models can do, per model. */
  capabilityTable(): IProviderCapabilityTable {
    return GEMINI_CAPABILITY_TABLE;
  }

  override effortTable(): IProviderModelEffortTable | undefined {
    return this.usesVerifiedGeminiEndpoint() ? GEMINI_TABLES.effort : undefined;
  }

  /** Facts the vendor published are the model's own, so they answer on any endpoint. */
  protected override limitsTable(): IProviderModelLimitsTable | undefined {
    return GEMINI_TABLES.limits;
  }

  protected override priceTable(): IProviderModelPriceTable | undefined {
    return GEMINI_TABLES.price;
  }

  protected override servesVendorEndpoint(): boolean {
    return this.usesVerifiedGeminiEndpoint();
  }

  override supportsTools(): boolean {
    return true;
  }

  override getCapabilities(): IProviderCapabilities {
    return geminiProviderCapabilities(
      this.enableWebTools,
      this.options.defaultModel,
      (this.client as { vertexai?: unknown } | undefined)?.vertexai === true,
    );
  }

  override validateConfig(): boolean {
    if (this.executor) {
      return this.executor.validateConfig();
    }
    return !!this.client && !!this.options && !!this.options.apiKey;
  }

  override async dispose(): Promise<void> {
    // Google client does not need explicit cleanup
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
          ? { state: 'sent' as const, id: 'thinkingConfig.thinkingLevel' }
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
}
