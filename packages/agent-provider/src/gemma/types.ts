import type {
  IExecutor,
  ILogger,
  TProviderOptionValueBase,
  TStatedModels,
} from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

export type TGemmaProviderOptionValue =
  | string
  | number
  | boolean
  | undefined
  | null
  | OpenAI
  | ILogger
  | IExecutor
  | TStatedModels
  | TProviderOptionValueBase
  | TGemmaProviderOptionValue[]
  | { [key: string]: TGemmaProviderOptionValue };

export interface IGemmaProviderOptions {
  [key: string]: TGemmaProviderOptionValue;

  apiKey?: string;
  /**
   * API base URL of the OpenAI-compatible endpoint serving the model.
   * Works with gateways (LiteLLM, OpenRouter), vLLM, Ollama, LM Studio, or any
   * other chat-completions server; model ids are passed through verbatim.
   */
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
  /** Limits and prices stated for models, by model ID; this provider has no table of its own. */
  models?: TStatedModels;
}
