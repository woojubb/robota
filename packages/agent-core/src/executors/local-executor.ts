import {
  createModelEffortOutcomeCollector,
  notifyModelEffortOutcome,
} from './local-executor-model-effort';
import { AbstractExecutor } from '../abstracts/abstract-executor';
import { createSettlementCollector } from './local-executor-settlement';
import { requireTimerLimit } from '../utils/timer-limit';

import type {
  IChatExecutionRequest,
  IStreamExecutionRequest,
  ILocalExecutorConfig,
  IExecutorChatResult,
  TExecutorStreamEvent,
} from '../interfaces/executor';
import type { TUniversalMessage, IAssistantMessage } from '../interfaces/messages';
import type { IChatOptions } from '../interfaces/provider';

/**
 * Local executor that directly delegates to AI provider instances
 *
 * This executor maintains a registry of AI provider instances and delegates
 * chat execution requests to the appropriate provider based on the provider
 * name in the request. This is the "traditional" execution mode where
 * API calls are made directly from the client.
 *
 * @example
 * ```typescript
 * import { LocalExecutor } from '@robota-sdk/agent-core';
 * import { OpenAIProvider } from '@robota-sdk/agent-provider/openai';
 *
 * const executor = new LocalExecutor();
 * executor.registerProvider('openai', new OpenAIProvider({ apiKey: 'sk-...' }));
 *
 * const response = await executor.executeChat({
 *   messages: [{ role: 'user', content: 'Hello!' }],
 *   provider: 'openai',
 *   model: 'gpt-4'
 * });
 * ```
 */
export class LocalExecutor extends AbstractExecutor {
  readonly name = 'local';
  readonly version = '1.0.0';

  private providers = new Map<string, IAIProviderInstance>();
  private config: Required<ILocalExecutorConfig>;

  constructor(config: ILocalExecutorConfig = {}) {
    super();
    this.config = {
      maxRetries: 3,
      enableLogging: false,
      ...config,
      timeout: requireTimerLimit('timeout', config.timeout ?? 30000),
      // Zero is no delay: the next attempt starts at once.
      retryDelay:
        config.retryDelay === 0 ? 0 : requireTimerLimit('retryDelay', config.retryDelay ?? 1000),
    };
  }

  /**
   * Register an AI provider instance for use with this executor
   *
   * @param name - Provider name (e.g., 'openai', 'anthropic', 'google')
   * @param provider - Provider instance that implements the required chat methods
   */
  registerProvider(name: string, provider: IAIProviderInstance): void {
    this.providers.set(name, provider);
  }

  /**
   * Unregister an AI provider
   *
   * @param name - Provider name to remove
   */
  unregisterProvider(name: string): void {
    this.providers.delete(name);
  }

  /**
   * Get registered provider instance
   *
   * @param name - Provider name
   * @returns Provider instance or undefined if not registered
   */
  getProvider(name: string): IAIProviderInstance | undefined {
    return this.providers.get(name);
  }

  /**
   * Execute a chat completion request by delegating to the appropriate provider
   */
  async executeChat(request: IChatExecutionRequest): Promise<IExecutorChatResult> {
    this.validateRequest(request);
    const provider = this.requireChatProvider(request);

    if (this.config.enableLogging) {
      this.logDebug(`Executing chat with provider: ${request.provider}, model: ${request.model}`);
    }

    try {
      let outcomes = createModelEffortOutcomeCollector();
      let settlements = createSettlementCollector();
      // Delegate to provider's chat method with retry logic
      const response = await this.withRetry(
        async () => {
          outcomes = createModelEffortOutcomeCollector();
          // Each attempt answers on its own: only the attempt that returned states the request.
          settlements = createSettlementCollector();
          const attemptSettlements = settlements;
          return await this.withTimeout(
            provider.chat(request.messages, {
              ...request.options,
              model: request.model,
              tools: request.tools,
              onModelEffortOutcome: (outcome) => {
                outcomes.observe(outcome);
              },
              onSettlement: attemptSettlements.observe,
            }),
            this.config.timeout,
          );
        },
        this.config.maxRetries,
        this.config.retryDelay,
      );

      // Ensure response is properly typed as AssistantMessage
      if (response.role !== 'assistant') {
        throw new Error(`Expected assistant message, got ${response.role}`);
      }
      const modelEffortOutcome = outcomes.terminal(request.provider);

      this.validateResponse(response);
      notifyModelEffortOutcome(this.logger, request.options, modelEffortOutcome);
      const settlement = settlements.statement();
      return {
        message: response as IAssistantMessage,
        ...(modelEffortOutcome !== undefined && { modelEffortOutcome }),
        ...(settlement !== undefined && { settlement }),
      };
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logError('Chat execution failed', err, {
        provider: request.provider,
        model: request.model,
      });
      throw err;
    }
  }

  /**
   * Execute a streaming chat completion request
   */
  async *executeChatStream(request: IStreamExecutionRequest): AsyncIterable<TExecutorStreamEvent> {
    this.validateRequest(request);

    const provider = this.providers.get(request.provider);
    if (!provider) {
      throw new Error(`Provider "${request.provider}" not registered with LocalExecutor`);
    }

    if (!provider.chatStream) {
      throw new Error(`Provider "${request.provider}" does not implement chatStream method`);
    }

    if (this.config.enableLogging) {
      this.logDebug(
        `Executing streaming chat with provider: ${request.provider}, model: ${request.model}`,
      );
    }

    try {
      const outcomes = createModelEffortOutcomeCollector();
      const settlements = createSettlementCollector();
      // Delegate to provider's chatStream method
      const stream = provider.chatStream(request.messages, {
        ...request.options,
        model: request.model,
        tools: request.tools,
        onModelEffortOutcome: (outcome) => {
          outcomes.observe(outcome);
        },
        onSettlement: settlements.observe,
      });

      for await (const chunk of stream) {
        this.validateResponse(chunk);
        yield { kind: 'message', message: chunk };
      }
      const modelEffortOutcome = outcomes.terminal(request.provider);
      notifyModelEffortOutcome(this.logger, request.options, modelEffortOutcome);
      const settlement = settlements.statement();
      yield {
        kind: 'terminal',
        ...(modelEffortOutcome !== undefined && { modelEffortOutcome }),
        ...(settlement !== undefined && { settlement }),
      };
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logError('Streaming chat execution failed', err, {
        provider: request.provider,
        model: request.model,
      });
      throw err;
    }
  }

  /**
   * Check if any registered providers support tools
   */
  override supportsTools(): boolean {
    for (const provider of this.providers.values()) {
      if (provider.supportsTools && provider.supportsTools()) {
        return true;
      }
    }
    return false;
  }

  /**
   * Validate executor configuration and all registered providers
   */
  override validateConfig(): boolean {
    try {
      // Validate executor config
      if (this.config.maxRetries < 0) {
        return false;
      }

      // Validate all registered providers
      for (const provider of this.providers.values()) {
        if (provider.validateConfig && !provider.validateConfig()) {
          return false;
        }
      }

      return true;
    } catch {
      // allow-fallback: a provider validateConfig that throws means the config is unusable → not runnable
      return false;
    }
  }

  /**
   * Clean up all registered providers
   */
  override async dispose(): Promise<void> {
    if (this.config.enableLogging) {
      this.logDebug(`Disposing ${this.providers.size} providers`);
    }

    const disposePromises: Promise<void>[] = [];

    for (const provider of this.providers.values()) {
      if (provider.dispose) {
        disposePromises.push(provider.dispose());
      }
    }

    await Promise.all(disposePromises);
    this.providers.clear();
  }

  private requireChatProvider(
    request: IChatExecutionRequest,
  ): IAIProviderInstance & { chat: NonNullable<IAIProviderInstance['chat']> } {
    const provider = this.providers.get(request.provider);
    if (!provider) {
      throw new Error(`Provider "${request.provider}" not registered with LocalExecutor`);
    }
    if (!provider.chat) {
      throw new Error(`Provider "${request.provider}" does not implement chat method`);
    }
    return provider as IAIProviderInstance & { chat: NonNullable<IAIProviderInstance['chat']> };
  }
}

/**
 * Interface that AI provider instances must implement to work with LocalExecutor
 *
 * This interface represents the subset of AI provider methods that LocalExecutor
 * needs to delegate to. It's designed to be compatible with existing BaseAIProvider
 * implementations from @robota-sdk packages.
 */
export interface IAIProviderInstance {
  /** Provider name */
  readonly name?: string;

  /** Chat completion method */
  chat?(messages: TUniversalMessage[], options?: IChatOptions): Promise<TUniversalMessage>;

  /** Streaming chat completion method */
  chatStream?(
    messages: TUniversalMessage[],
    options?: IChatOptions,
  ): AsyncIterable<TUniversalMessage>;

  /** Check if provider supports tools */
  supportsTools?(): boolean;

  /** Validate provider configuration */
  validateConfig?(): boolean;

  /** Clean up provider resources */
  dispose?(): Promise<void>;
}
