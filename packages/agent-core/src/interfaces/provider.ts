import type { TUniversalMessage, IToolCall } from './messages';
import type { IProviderCapabilityTable } from './model-capability';
import type { TModelFallbackCallback } from './model-fallback';
import type {
  IModelEffortResolution,
  IModelEffortOutcome,
  IProviderModelEffortTable,
  TModelEffortOutcomeCallback,
  TModelEffortSelection,
} from './model-effort-capability';
import { createDefaultProviderCapabilities } from './provider-capabilities';
import type { IProviderCapabilities, IProviderNativeWebToolRequest } from './provider-capabilities';
import type { IProviderSpecificOptions } from './provider-specific-options';
import type { IToolSchema } from './tool-schema';
import type { IModelRef } from './role-model';
import type { IOutboundTraceContext } from './trace-context';
import type { TUniversalValue } from './universal-value';

export type {
  IProviderCapabilities,
  IProviderFunctionCallingCapability,
  IProviderNativeWebToolCapabilities,
  IProviderNativeWebToolCapability,
  IProviderNativeWebToolRequest,
} from './provider-capabilities';
export {
  assertProviderNativeWebToolsAvailable,
  createDefaultProviderCapabilities,
} from './provider-capabilities';

/**
 * Reusable type definitions for provider layer
 */

/**
 * Provider configuration value type
 * Used for storing provider-specific configuration values
 */
export type TProviderConfigValue = string | number | boolean;

/** Whether registration transfers responsibility for closing the provider to the agent. */
export type TProviderOwnership = 'owned' | 'borrowed';

export interface IProviderRegistrationOptions {
  /** Defaults to owned. Borrowed providers are closed by their external owner. */
  ownership?: TProviderOwnership;
}

export type { IProviderSpecificOptions } from './provider-specific-options';
export type { TModelEffort, TModelEffortSelection } from './model-effort-capability';
export { isModelEffort, MODEL_EFFORT_VALUES } from './model-effort-capability';

// The universal JSON-schema subset is declared in `./tool-schema`: it is its own concept,
// reached by producers, validators and four provider adapters. Re-exported here so
// `from './provider'` imports of these names resolve.
export type {
  IObjectParameterSchema,
  IParameterSchema,
  IToolSchema,
  TJSONSchemaEnum,
  TJSONSchemaKind,
  TParameterDefaultValue,
} from './tool-schema';

/**
 * Token usage statistics
 */
export interface ITokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/**
 * @deprecated Use {@link ITokenUsageWithPromptCache} for provider usage.
 */
export interface ITokenUsageWithCacheRead extends ITokenUsage {
  /**
   * The part of `promptTokens` the provider served from its prompt cache — a subset of
   * `promptTokens`, not an addition to it. Present only when the provider reported it.
   */
  cacheReadTokens?: number;
}

/** Provider usage carries the prompt-cache counts without widening the shared token usage triple. */
export interface ITokenUsageWithPromptCache extends ITokenUsageWithCacheRead {
  /**
   * The part of `promptTokens` the provider wrote into its prompt cache — a subset of
   * `promptTokens`, not an addition to it. Present only when the provider reported it.
   */
  cacheWriteTokens?: number;
}

/**
 * Raw provider response interface
 */
export interface IRawProviderResponse {
  content: string | null;
  toolCalls?: IToolCall[];
  usage?: ITokenUsage;
  finishReason?: string;
  model?: string;
  metadata?: Record<string, TProviderConfigValue>;
  /** One terminal effort result for generic raw non-streaming calls or the explicit stream envelope. */
  modelEffortOutcome?: IModelEffortOutcome;
}

/**
 * Provider request payload
 */
export interface IProviderRequest {
  messages: TUniversalMessage[];
  model?: string;
  /** Caller selection retained until the adapter resolves its verified model table. */
  effort?: TModelEffortSelection;
  /** Immutable adapter-bound resolution handoff for this request. */
  effortResolution?: IModelEffortResolution;
  /** Local-only observer for the terminal serializable outcome. */
  onModelEffortOutcome?: TModelEffortOutcomeCallback;
  temperature?: number;
  maxTokens?: number;
  tools?: IToolSchema[];
  systemMessage?: string;
  metadata?: Record<string, string | number | boolean>;
}

export type TTextDeltaCallback = (delta: string) => void;

export type TThinkingDeltaCallback = (delta: string) => void;

export type TProviderNativeRawPayloadKind = 'request' | 'response' | 'stream_event';

export type TProviderNativeRawPayload = string | number | boolean | object | null | undefined;

export interface IProviderNativeRawPayloadEvent {
  provider: string;
  apiSurface?: string;
  payloadKind: TProviderNativeRawPayloadKind;
  payload: TProviderNativeRawPayload;
  sequence?: number;
  metadata?: Record<string, TProviderConfigValue>;
}

export type TProviderNativeRawPayloadCallback = (event: IProviderNativeRawPayloadEvent) => void;

/**
 * Tool-invocation directive threaded per model invocation.
 *
 * Canonical SSOT for the union. `'auto'` lets the model decide (provider default),
 * `'none'` suppresses tool calls for the invocation, `'required'` forces the model to call
 * some tool, and `{ tool: name }` forces a call to the named tool. Core validates that a
 * named tool exists in the invocation's tool list and that `'required'`/named forcing is
 * only used when tools are present — a violation throws instead of degrading silently.
 * Within a multi-round run, forcing directives apply to the FIRST model call only; rounds
 * after tool results revert to `'auto'` so the model can consume the results and finish.
 */
export type TToolChoice = 'auto' | 'none' | 'required' | { tool: string };

/**
 * Options for AI provider chat requests
 */
export interface IChatOptions extends IProviderSpecificOptions {
  /** Tool schemas to provide to the AI provider */
  tools?: IToolSchema[];
  /** Maximum number of tokens to generate */
  maxTokens?: number;
  /** Temperature for response randomness (0-1) */
  temperature?: number;
  /**
   * Reasoning-effort dial for this invocation. Native-effort providers map it to their
   * request parameter; providers without native effort ignore it (documented no-op).
   * Threaded from session/model options; `auto` remains provider-default selection until resolution.
   */
  effort?: TModelEffortSelection;
  /** Immutable adapter-bound resolution handoff for this request. */
  effortResolution?: IModelEffortResolution;
  /** Local-only observer for this request's terminal model-effort outcome. */
  onModelEffortOutcome?: TModelEffortOutcomeCallback;
  /** Model to use for the request */
  model?: string;
  /** Callback for text deltas during streaming. When provided, the provider
   *  should use streaming internally and call this for each text chunk,
   *  while still returning the complete assembled message. */
  onTextDelta?: TTextDeltaCallback;
  /** Callback for reasoning text a provider streams while it thinks. This text is never part of the
   *  reply: it is not in the returned message, and `onTextDelta` never receives it. A provider that
   *  sends no reasoning text never calls it. Where the model reasons in separate pieces, each later
   *  piece starts on a new paragraph (`\n\n`), so the deltas read as paragraphs when concatenated. */
  onThinkingDelta?: TThinkingDeltaCallback;
  /** Signal a complete generation before independently bounded provider bookkeeping.
   *  Ends the inference idle guard while retaining caller cancellation. */
  onInferenceComplete?: () => void;
  /** Callback for provider-owned native SDK request/response/stream payload capture. */
  onProviderNativeRawPayload?: TProviderNativeRawPayloadCallback;
  /** AbortSignal for cancelling the provider call */
  signal?: AbortSignal;
  /**
   * Trusted trace context for THIS invoked call. Core sets it only on a call it actually hands to the
   * adapter, and only for a provider that answers `canPropagateTraceContext()` with true. An adapter
   * adds `traceparent` (via `traceHeadersFor`) to its per-request headers when its effective origin
   * is listed, after raw-payload capture, and never copies this into any captured payload.
   */
  outboundTraceContext?: IOutboundTraceContext;
  /**
   * Tool-invocation directive for this call. Adapters map it onto their wire format
   * (`tool_choice` / `functionCallingConfig`); omitted = provider default ('auto').
   */
  toolChoice?: TToolChoice;
  /** Provider-native hosted web tools requested for this call */
  nativeWebTools?: IProviderNativeWebToolRequest;
  /** Request structured output from the provider (`json_schema` carries the schema). */
  responseFormat?:
    | { type: 'text' | 'json_object' }
    | { type: 'json_schema'; name?: string; schema: Record<string, TUniversalValue> };
  /**
   * The run this call belongs to: the same for every call of one run and different for the next.
   * A provider that can answer on another model keys its per-run choice on it; a call without one
   * belongs to no run and starts from the requested model.
   */
  executionId?: string;
  /** Told when this request moved to another model, so the caller can attribute the answer. */
  onModelFallback?: TModelFallbackCallback;
  /**
   * Any other model this request moves to must offer at least the requested model's context
   * window; a model whose window is unknown counts as smaller. Set by compaction, whose input was
   * sized to the requested model.
   */
  preserveContextWindow?: boolean;
}

/**
 * Provider-agnostic AI Provider interface
 * This interface uses only TUniversalMessage types and avoids provider-specific types
 */
export interface IAIProvider {
  /** Provider identifier */
  readonly name: string;
  /** Provider version */
  readonly version: string;

  /**
   * Generate response from AI model using TUniversalMessage
   * @param messages - Array of TUniversalMessage from conversation history
   * @param options - Chat options including tools, model settings, etc.
   * @returns Promise resolving to a TUniversalMessage response
   */
  chat(messages: TUniversalMessage[], options?: IChatOptions): Promise<TUniversalMessage>;

  /**
   * Generate streaming response from AI model using TUniversalMessage
   * @param messages - Array of TUniversalMessage from conversation history
   * @param options - Chat options including tools, model settings, etc.
   * @returns AsyncIterable of TUniversalMessage chunks
   */
  chatStream?(
    messages: TUniversalMessage[],
    options?: IChatOptions,
  ): AsyncIterable<TUniversalMessage>;

  /**
   * Generate response from AI model (raw provider response)
   * @param payload - Provider request payload
   * @returns Promise resolving to raw provider response
   */
  generateResponse(payload: IProviderRequest): Promise<IRawProviderResponse>;

  /**
   * Generate streaming response from AI model (raw provider response)
   * @param payload - Provider request payload
   * @returns AsyncIterable of raw provider response chunks
   */
  generateStreamingResponse?(payload: IProviderRequest): AsyncIterable<IRawProviderResponse>;

  /**
   * Check if the provider supports tool calling
   * @returns true if tool calling is supported
   */
  supportsTools(): boolean;

  /**
   * Report provider-neutral capability state.
   * Providers without native web support can omit this and use default capability helpers.
   */
  getCapabilities?(): IProviderCapabilities;

  /**
   * Opt a particular request into the text response cache. Return a nonempty, non-secret scope
   * only when this request is stateless and skipping the provider skips no effects, including
   * provider-hosted tools. This synchronous probe must not mutate inputs or produce effects.
   * The provider must not use message IDs, timestamps, host execution IDs,
   * callbacks, signals, tracing, or JavaScript object identity to change the answer, and must not
   * require non-text observations to be reproduced on a cache hit. The scope must change whenever
   * configurations can produce different answers for the same retained request. If configuration
   * changes during a call, its scope must advance to a fresh revision and must not reuse an earlier
   * value while that call can still settle. Return undefined when these guarantees cannot be made.
   * Core also partitions entries by provider instance and refuses routed requests.
   */
  textResponseCacheScope?(options: IChatOptions): string | undefined;

  /**
   * What this provider's models can do.
   *
   * `supportsTools()` answers for the vendor, which is the wrong granularity when models differ.
   * This is the per-MODEL answer, declared by the package that ships the adapter and reachable from
   * the instance — the catalog on `IProviderDefinition` is discovery, which the instance never
   * holds. Optional, and silence is NOT denial: see `interfaces/model-capability.ts`.
   */
  capabilityTable?(): IProviderCapabilityTable | undefined;

  /**
   * Source-dated effort data for exact models this adapter can verify. Optional: a missing table is
   * a visible `not-applied` result, never a vendor-wide inferred default.
   */
  effortTable?(): IProviderModelEffortTable | undefined;

  /**
   * Whether this provider instance is pointed at its vendor's own endpoint.
   *
   * A provider configured with a custom `baseURL` still speaks the vendor's protocol, but the
   * vendor's guarantees are no longer the ones in force — a gateway can accept a structured-output
   * parameter and forward a request that ignores it, so the runtime would claim enforcement the
   * endpoint does not provide.
   *
   * Separate from `capabilityTable()` deliberately. Endpoint identity and capability declaration are
   * independent facts, and coupling them would force a provider with no verified table to invent one
   * in order to report its endpoint. Silence means the provider did not say, which is not a claim
   * that the endpoint is the vendor's.
   */
  endpointIsVendorDefault?(): boolean;

  /**
   * Whether this instance can put a trusted `traceparent` on its own HTTP requests: it knows its
   * effective origin and sends through a transport it controls. Optional, and silence means it
   * cannot — core then sends it no trace context and tells the host which provider could not.
   */
  canPropagateTraceContext?(): boolean;

  /**
   * Where a request for `model` in the run `executionId` will go first. Only a provider that can
   * answer on another model implements it; absent, the request goes to this provider and `model`.
   */
  resolveModelRoute?(model: string, executionId?: string): IModelRef;

  /**
   * Validate provider configuration
   * @returns true if configuration is valid
   */
  validateConfig(): boolean;

  /**
   * Clean up resources when provider is no longer needed
   */
  dispose?(): Promise<void>;

  /**
   * Close provider connections and cleanup resources
   */
  close?(): Promise<void>;
}

/**
 * Resolve provider-neutral capability state for a provider instance.
 *
 * Defined here (not in `./provider-capabilities`) because it takes an `IAIProvider`, which is
 * declared in this module; `./provider-capabilities` has no dependency back on `./provider`.
 */
export function getProviderCapabilities(provider: IAIProvider): IProviderCapabilities {
  const supportsTools =
    typeof provider.supportsTools === 'function' ? provider.supportsTools() : false;
  return provider.getCapabilities?.() ?? createDefaultProviderCapabilities(supportsTools);
}

/**
 * Provider options interface
 */
export interface IProviderOptions {
  apiKey?: string;
  baseURL?: string;
  timeout?: number;
  retries?: number;
  maxConcurrentRequests?: number;
  defaultModel?: string;
  organization?: string;
  project?: string;
  /** Additional provider-specific configuration */
  extra?: Record<string, TProviderConfigValue>;
}

/**
 * Base union for provider option values.
 *
 * Purpose:
 * - Enable provider packages to compose their own option value unions without redefining the primitives.
 * - Keep the shared axis in @robota-sdk/agent-core (SSOT).
 *
 * Note:
 * - Provider packages may extend this with provider-specific runtime objects (e.g., OpenAI/Anthropic clients).
 */
export type TProviderOptionValueBase =
  | string
  | number
  | boolean
  | undefined
  | null
  | TProviderOptionValueBase[]
  | { [key: string]: TProviderOptionValueBase };
