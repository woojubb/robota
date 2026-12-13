import type { IExecutor, TProviderOptionValueBase, TStatedModels } from '@robota-sdk/agent-core';

/**
 * Valid provider option value types
 */
export type TGeminiProviderOptionValue =
  | string
  | number
  | boolean
  | undefined
  | null
  | IExecutor
  | TStatedModels
  | TProviderOptionValueBase
  | TGeminiProviderOptionValue[]
  | { [key: string]: TGeminiProviderOptionValue };

export interface IGeminiSafetySetting {
  [key: string]: TGeminiProviderOptionValue;
  category: string;
  threshold: string;
  method?: string;
}

export interface IGeminiThinkingConfig {
  [key: string]: TGeminiProviderOptionValue;
  includeThoughts?: boolean;
  thinkingBudget?: number;
  thinkingLevel?: string;
}

/**
 * Gemini API provider options
 */
export interface IGeminiProviderOptions {
  /**
   * Additional provider-specific options
   */
  [key: string]: TGeminiProviderOptionValue;

  /**
   * Limits and prices stated for models, by model ID. A stated member wins over the vendor's table, and a
   * model the table does not list is described only by what is stated here.
   */
  models?: TStatedModels;

  /** Google AI API key */
  apiKey: string;

  /**
   * Default model used when chat options do not provide a model.
   */
  defaultModel?: string;

  /**
   * Attach Google Search to requests that can carry it (default: off). A provider profile sets it with
   * `options.nativeWebTools.webSearch`.
   */
  enableWebTools?: boolean;

  /**
   * Response MIME type
   * - 'text/plain': Plain text response (default)
   * - 'application/json': JSON response format
   */
  responseMimeType?: 'text/plain' | 'application/json';

  /**
   * Response schema for JSON output (only used when responseMimeType is 'application/json')
   */
  responseSchema?: Record<string, TGeminiProviderOptionValue>;

  /**
   * JSON Schema response format for current Gemini structured output support.
   * Mutually exclusive with responseSchema.
   */
  responseJsonSchema?: Record<string, TGeminiProviderOptionValue>;

  /**
   * Default safety settings applied to every direct Gemini request.
   * Per-request google.safetySettings overrides this value.
   */
  safetySettings?: IGeminiSafetySetting[];

  /**
   * Default thinking configuration for Gemini models that support thinking.
   */
  thinkingConfig?: IGeminiThinkingConfig;

  /**
   * Provider-level function calling config passed through to Gemini config.
   */
  toolConfig?: Record<string, TGeminiProviderOptionValue>;

  /**
   * Optional default response modalities for Gemini generation config.
   * Example: ['TEXT', 'IMAGE']
   */
  defaultResponseModalities?: Array<'TEXT' | 'IMAGE'>;

  /**
   * Optional allowlist of models that support image generation/editing.
   * When set, a request whose response modalities include IMAGE and whose model is not
   * listed is rejected. When omitted or empty, every model is accepted.
   */
  imageCapableModels?: string[];

  /**
   * Optional executor for handling AI requests
   *
   * When provided, the provider delegates every chat call to this executor instead of calling the
   * API itself — for example to route calls through your own server. Implement `IExecutor` from
   * `@robota-sdk/agent-core`; `LocalExecutor` is the in-process one.
   *
   * @example
   * ```typescript
   * import { LocalExecutor } from '@robota-sdk/agent-core';
   *
   * const executor = new LocalExecutor();
   * executor.registerProvider('gemini', new GeminiProvider({ apiKey: 'AIza...' }));
   *
   * // `apiKey` is required by the type; the executor makes the calls.
   * const provider = new GeminiProvider({ apiKey: 'unused', executor });
   * ```
   */
  executor?: IExecutor;
}
