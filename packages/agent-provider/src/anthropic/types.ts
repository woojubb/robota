import type Anthropic from '@anthropic-ai/sdk';
import type { IExecutor, TProviderOptionValueBase, TStatedModels } from '@robota-sdk/agent-core';

/**
 * Valid provider option value types
 */
export type TAnthropicProviderOptionValue =
  | string
  | number
  | boolean
  | undefined
  | null
  | Anthropic
  | IExecutor
  | TStatedModels
  | TProviderOptionValueBase
  | TAnthropicProviderOptionValue[]
  | { [key: string]: TAnthropicProviderOptionValue };

/**
 * Anthropic provider options
 *
 * Note: Anthropic API doesn't support response format configuration.
 * JSON output can be requested through prompt instructions.
 */
export interface IAnthropicProviderOptions {
  /**
   * Additional provider-specific options
   */
  [key: string]: TAnthropicProviderOptionValue;

  /**
   * Anthropic API key (required when client and executor are not provided)
   */
  apiKey?: string;

  /**
   * Request timeout of the client in milliseconds, from 1 to 2147483647; anything else is refused
   * when the provider is made. Default: the client's own.
   */
  timeout?: number;

  /**
   * Model to request when a chat call names none. A provider definition sets it from the configured
   * model.
   */
  defaultModel?: string;

  /**
   * Attach Anthropic's server-side `web_search` tool to every request that may use tools (default:
   * off). The API runs the tool itself, so nothing is registered locally. A provider definition sets
   * it from the profile option `nativeWebTools.webSearch`.
   */
  enableWebTools?: boolean;

  /**
   * API base URL (default: Anthropic's official endpoint).
   * Point this at any Anthropic-Messages-API-compatible endpoint — e.g. a
   * proxy/gateway that speaks the Messages protocol. For OpenAI-protocol
   * gateways use the service's own provider, or the OpenAI provider's
   * `baseURL` with a gateway model slug, instead.
   */
  baseURL?: string;

  /**
   * Limits and prices stated for models, by model ID. A stated member wins over the vendor's table, and a
   * model the table does not list can be used without `maxTokens` once its `maxOutput` is stated here.
   */
  models?: TStatedModels;

  /**
   * Anthropic client instance (optional: will be created from apiKey if not provided)
   * Use this path for advanced Anthropic SDK authentication that is outside
   * the runtime's normal API-key setup flow.
   */
  client?: Anthropic;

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
   * executor.registerProvider('anthropic', new AnthropicProvider({ apiKey: 'sk-ant-...' }));
   *
   * const provider = new AnthropicProvider({ executor });
   * ```
   */
  executor?: IExecutor;
}
