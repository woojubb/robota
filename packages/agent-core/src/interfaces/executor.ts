import type { IChatOptions } from './provider';
import type { IToolSchema } from './tool-schema';
import type { TUniversalMessage, IAssistantMessage } from './messages';
import type { IModelEffortOutcome } from './model-effort-capability';
import type { IProviderCallStatement } from './provider-settlement';

/**
 * Request for executing a streaming chat completion through an executor
 */
export interface IChatExecutionRequest {
  /** Array of messages in the conversation */
  messages: TUniversalMessage[];
  /** Chat options including model, temperature, etc. */
  options?: IChatOptions;
  /** Available tools for the AI to use */
  tools?: IToolSchema[];
  /** Target AI provider (e.g., 'openai', 'anthropic', 'google') */
  provider: string;
  /** Specific model to use */
  model: string;
}

/**
 * Request for executing a streaming chat completion through an executor
 */
export interface IStreamExecutionRequest extends IChatExecutionRequest {
  /** Indicates this is a streaming request */
  stream: true;
}

/** Terminal result of a non-streaming executor call; outcome metadata is not part of the message. */
export interface IExecutorChatResult {
  message: IAssistantMessage;
  modelEffortOutcome?: IModelEffortOutcome;
  /**
   * What the adapter stated for the request. An executor that answers from elsewhere carries a
   * final cost: a pending one does not cross a process boundary.
   */
  settlement?: IProviderCallStatement;
}

/** A streamed message, kept separate from the one result-bearing terminal event. */
export interface IExecutorStreamMessageEvent {
  kind: 'message';
  message: TUniversalMessage;
}

/** Exactly one successful stream terminal is emitted after all message events. */
export interface IExecutorStreamTerminalEvent {
  kind: 'terminal';
  modelEffortOutcome?: IModelEffortOutcome;
  /** What the adapter stated for the request; see {@link IExecutorChatResult.settlement}. */
  settlement?: IProviderCallStatement;
}

export type TExecutorStreamEvent = IExecutorStreamMessageEvent | IExecutorStreamTerminalEvent;

/**
 * Interface for executing AI provider operations
 *
 * Executors abstract the execution mechanism, so a provider can call its API directly or hand the
 * call to something else (a server of your own, a cache). `LocalExecutor` is the in-process one;
 * any other is yours to implement.
 */
export interface IExecutor {
  /**
   * Execute a chat completion request
   *
   * @param request - Chat execution request with messages, options, and tools
   * @returns Promise resolving to an assistant message plus one terminal outcome envelope
   *
   * @example
   * ```typescript
   * const response = await executor.executeChat({
   *   messages: [{ role: 'user', content: 'Hello!' }],
   *   options: { model: 'gpt-4', temperature: 0.7 },
   *   provider: 'openai',
   *   model: 'gpt-4'
   * });
   * ```
   */
  executeChat(request: IChatExecutionRequest): Promise<IExecutorChatResult>;

  /**
   * Execute a streaming chat completion request
   *
   * @param request - Streaming chat execution request
   * @returns AsyncIterable of message events followed by exactly one terminal event
   *
   * @example
   * ```typescript
   * for await (const event of executor.executeChatStream({
   *   messages: [{ role: 'user', content: 'Tell me a story' }],
   *   options: { model: 'gpt-4' },
   *   provider: 'openai',
   *   model: 'gpt-4',
   *   stream: true
   * })) {
   *   if (event.kind === 'message') console.log(event.message.content);
   *   else console.log(event.modelEffortOutcome);
   * }
   * ```
   */
  executeChatStream?(request: IStreamExecutionRequest): AsyncIterable<TExecutorStreamEvent>;

  /**
   * Check if the executor supports tool calling
   * @returns true if tool calling is supported
   */
  supportsTools(): boolean;

  /**
   * Validate executor configuration
   * @returns true if configuration is valid
   */
  validateConfig(): boolean;

  /**
   * Clean up resources when executor is no longer needed
   */
  dispose?(): Promise<void>;

  /**
   * Get executor name/identifier
   */
  readonly name: string;

  /**
   * Get executor version
   */
  readonly version: string;
}

/**
 * Configuration options for local executor
 */
export interface ILocalExecutorConfig {
  /** Limit of one chat attempt: a whole number of milliseconds from 1 to 2147483647. Default 30 000. */
  timeout?: number;
  /** Maximum number of retry attempts */
  maxRetries?: number;
  /** Milliseconds between attempts, whole and up to 2147483647; 0 is no delay. Default 1000. */
  retryDelay?: number;
  /** Whether to enable request/response logging */
  enableLogging?: boolean;
}
