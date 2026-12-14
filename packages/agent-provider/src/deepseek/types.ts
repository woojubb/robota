import type {
  IOpenAICompatibleProviderOptions,
  TOpenAICompatibleExtraBody,
} from '../openai-compatible/index.js';
import type {
  IExecutor,
  ILogger,
  TProviderOptionValueBase,
  TStatedModels,
} from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

export type TDeepSeekThinkingMode = 'enabled' | 'disabled';
export type TDeepSeekReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface IDeepSeekThinkingConfig {
  type: TDeepSeekThinkingMode;
}

export type TDeepSeekProviderOptionValue =
  | string
  | number
  | boolean
  | undefined
  | null
  | IDeepSeekThinkingConfig
  | TOpenAICompatibleExtraBody
  | OpenAI
  | ILogger
  | IExecutor
  | TStatedModels
  | TProviderOptionValueBase
  | TDeepSeekProviderOptionValue[]
  | { [key: string]: TDeepSeekProviderOptionValue };

export interface IDeepSeekProviderOptions extends IOpenAICompatibleProviderOptions {
  [key: string]: TDeepSeekProviderOptionValue;

  /**
   * API base URL (default: DeepSeek's OpenAI-compatible endpoint).
   * Any OpenAI-compatible server works — gateways (LiteLLM, OpenRouter), vLLM,
   * Ollama, LM Studio; model ids are passed through verbatim.
   */
  baseURL?: string;
  thinking?: TDeepSeekThinkingMode;
  reasoningEffort?: TDeepSeekReasoningEffort;
}
