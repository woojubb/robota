import { ExecutionEventEmitter } from './execution-event-emitter';
import { continueJournaledExecution } from './execution-continuation';
import { resumeJournaledToolCalls } from './execution-resume';
import type {
  IResumeExecutionOptions,
  IResumeToolCallsOptions,
  IResumeToolCallsResult,
} from '../interfaces/execution-journal';
import { runExecutionLoop, finalizeExecution } from './execution-pipeline';
import { prepareManagedRun } from './execution-managed-run';
import { runPreparedManagedTurn } from './execution-managed-turn';
import { announceAppend } from './execution-event-helpers';
import {
  resolveProviderAndTools,
  validateProvider,
  initializeConversationStore,
  handleExecutionError,
  generateExecutionId,
  requireConversationId,
  buildFullExecutionContext,
} from './execution-service-helpers';
import { buildFinalResult } from './execution-failure';
import { executeStream as executeStreamFn } from './execution-stream';
import {
  type IExecutionRoundState,
  type IExecutionContext,
  type ICoreExecutionResult,
  type IExecutionServicePluginStats,
} from './execution-types';
import { userMessageMetadata } from './execution-user-message';
import { callPluginHook, type TPluginWithHooks } from './plugin-hook-dispatcher';
import { ToolExecutionService, TOOL_EVENTS } from './tool-execution-service';
import { toolExecutionLifecycle } from './tool-execution-lifecycle';
import { isAbortFailure } from '../utils/abort-classification';
import { isExecutionControlError } from '../utils/execution-control-error';
import { createLogger, type ILogger } from '../utils/logger';

import type {
  TAgentExecutionConfig as IAgentConfig,
  IAssistantMessage,
  IExecutionContextInjection,
} from '../interfaces/agent';
import type { IEventService } from '../interfaces/event-service';
import type { IExecutionProviderManager, IToolManager } from '../interfaces/manager';
import { isManagedRunProvider } from '../interfaces/managed-provider';
import type { TUniversalMessage } from '../interfaces/messages';
import type {
  IToolExecutionContext,
  IToolExecutionResult,
  TToolParameters,
} from '../interfaces/tool';
import type { TMetadata } from '../interfaces/types';
import type {
  ConversationHistory,
  ConversationStore,
} from '../managers/conversation-history-manager';
import type { ExecutionCacheService } from './cache/execution-cache-service';

// Re-export constants for public API compatibility
export { EXECUTION_EVENTS, EXECUTION_EVENT_PREFIX } from './execution-constants';

/** What the frame needs from a turn's kind: its store, its START, and the middle of the turn. */
interface IPreparedTurn {
  store: ConversationStore;
  announceStart(): void;
  /** Runs in the same synchronous step as the user message's commit, immediately before it. */
  begin?(): void;
  run(turn: {
    roundState: IExecutionRoundState;
    turnMessageId: string | undefined;
  }): Promise<ICoreExecutionResult>;
}

function newRoundState(): IExecutionRoundState {
  return {
    toolsExecuted: [],
    toolCallOutcomes: [],
    currentRound: 0,
    runningAssistantCount: 0,
    lastTrackedAssistantMessage: undefined,
    cumulativeInputTokens: 0,
    consecutiveUnknownToolFailureRounds: 0,
    sameToolInputCounts: new Map(),
  };
}

/** Orchestrates the execution pipeline: AI provider, tool execution, and plugin lifecycle. */
export class ExecutionService {
  private toolExecutionService: ToolExecutionService;
  private aiProviders: IExecutionProviderManager;
  private tools: IToolManager;
  private conversationHistory: ConversationHistory;
  private plugins: TPluginWithHooks[] = [];
  private logger: ILogger;
  private eventEmitter: ExecutionEventEmitter;
  private cacheService?: ExecutionCacheService;

  constructor(
    aiProviders: IExecutionProviderManager,
    tools: IToolManager,
    conversationHistory: ConversationHistory,
    eventService?: IEventService,
    executionContext?: IExecutionContextInjection,
    cacheService?: ExecutionCacheService,
  ) {
    this.toolExecutionService = new ToolExecutionService(tools);
    this.aiProviders = aiProviders;
    this.tools = tools;
    this.conversationHistory = conversationHistory;
    this.plugins = [];
    this.logger = createLogger('ExecutionService');
    if (!eventService) {
      throw new Error('[EXECUTION] EventService is required');
    }
    this.eventEmitter = new ExecutionEventEmitter(eventService, this.logger, executionContext);
    this.cacheService = cacheService;
  }

  /**
   * Session-scoped "ask the user" port — delegates to the tool execution layer so every
   * tool call's context carries `ask` when an interactive user is attached.
   */
  setAskHandler(ask: Parameters<ToolExecutionService['setAskHandler']>[0]): void {
    this.toolExecutionService.setAskHandler(ask);
  }

  /** A direct catalog call uses the same batch boundary, without a provider/history round. */
  async invokeRuntimeTool(
    name: string,
    parameters: TToolParameters,
    context: IToolExecutionContext,
  ): Promise<IToolExecutionResult> {
    // Preserve the existing failed result for an invalid direct call lacking its identity.
    if (!context.executionId)
      return this.toolExecutionService.executeTool(name, parameters, context, 'registered');
    let executionStarted = false;
    const finishPluginExecution = async (success: boolean): Promise<void> => {
      try {
        await callPluginHook(
          this.plugins,
          'afterToolExecution',
          {
            executionContext: {
              executionId: context.executionId,
              sessionId: context.sessionId,
              userId: context.userId,
            },
            executionResult: {
              success,
              toolsExecuted: 1,
              toolCalls: [{ id: context.executionId, name, ...(success ? {} : { result: null }) }],
            },
          },
          this.logger,
        );
      } catch {
        // Completion observers cannot replace a settled result or the original failure.
      }
    };
    try {
      const outcome = await this.toolExecutionService.executeTools({
        requests: [
          {
            toolName: name,
            parameters,
            executionId: context.executionId,
            ownerType: context.ownerType ?? 'tool',
            ownerId: context.ownerId ?? context.executionId,
            ownerPath: context.ownerPath,
            eventService: context.eventService,
            baseEventService: context.baseEventService,
            metadata: context.metadata,
            ask: context.ask,
          },
        ],
        mode: 'sequential',
        catalog: 'registered',
        parentContext: context,
        signal: context.signal,
        lifecycle: toolExecutionLifecycle({
          plugins: this.plugins,
          logger: this.logger,
          executionId: context.executionId,
          sessionId: context.sessionId,
          userId: context.userId,
          onExecutionStart: () => (executionStarted = true),
        }),
      });
      const result = outcome.results[0];
      if (!result) {
        throw outcome.errors[0] ?? new Error('[EXECUTION] Direct tool call did not settle');
      }
      if (result.metadata?.dispatchStatus === 'not-dispatched') {
        context.eventService?.emit(TOOL_EVENTS.CALL_ERROR, {
          timestamp: new Date(),
          toolName: name,
          error: result.error ?? 'Tool call was not dispatched',
        });
      }
      if (executionStarted) await finishPluginExecution(result.success);
      return result;
    } catch (error) {
      if (executionStarted) await finishPluginExecution(false);
      throw error;
    }
  }

  resume(
    conversationId: string,
    options: IResumeExecutionOptions,
    config: IAgentConfig,
  ): Promise<ICoreExecutionResult> {
    return continueJournaledExecution(
      this.conversationHistory.getConversationStore(conversationId),
      conversationId,
      options,
      config,
      (executionConfig) => resolveProviderAndTools(this.aiProviders, this.tools, executionConfig),
      {
        toolExecutionService: this.toolExecutionService,
        plugins: this.plugins,
        logger: this.logger,
        eventEmitter: this.eventEmitter,
        cacheService: this.cacheService,
      },
    );
  }

  /** Reuse the normal tool pipeline for the latest durable batch. */
  resumeToolCalls(
    conversationId: string,
    options: IResumeToolCallsOptions,
    config: IAgentConfig,
  ): Promise<IResumeToolCallsResult> {
    return resumeJournaledToolCalls(
      this.conversationHistory.getConversationStore(conversationId),
      conversationId,
      options,
      {
        toolExecutionService: this.toolExecutionService,
        plugins: this.plugins,
        logger: this.logger,
        eventEmitter: this.eventEmitter,
      },
      config,
    );
  }

  /** Register a plugin */
  registerPlugin(plugin: TPluginWithHooks): void {
    const pluginPriority = plugin.priority ?? 0;
    const insertIndex = this.plugins.findIndex((p) => (p.priority ?? 0) < pluginPriority);
    if (insertIndex === -1) {
      this.plugins.push(plugin);
    } else {
      this.plugins.splice(insertIndex, 0, plugin);
    }
    this.logger.debug('Plugin registered', { pluginName: plugin.name, priority: pluginPriority });
  }

  /** Remove a plugin */
  removePlugin(pluginName: string): boolean {
    const index = this.plugins.findIndex((p) => p.name === pluginName);
    if (index !== -1) {
      this.plugins.splice(index, 1);
      this.logger.debug('Plugin removed', { pluginName });
      return true;
    }
    return false;
  }

  /** Get a plugin by name */
  getPlugin(pluginName: string): TPluginWithHooks | undefined {
    return this.plugins.find((p) => p.name === pluginName);
  }

  /** Get all registered plugins */
  getPlugins(): TPluginWithHooks[] {
    return [...this.plugins];
  }

  /**
   * One turn, whichever kind of provider answers it. The frame owns what every turn does the same
   * way: refusals before START, the user message and its hooks, the classification of how the turn
   * ended, and the failure announcement. A kind supplies only what lies between the hooks and the
   * reply.
   */
  async execute(
    input: string,
    messages: TUniversalMessage[],
    config: IAgentConfig,
    context?: Partial<IExecutionContext>,
  ): Promise<ICoreExecutionResult> {
    const executionId = generateExecutionId();
    const startTime = new Date();
    const conversationId = requireConversationId(context, 'execute');

    const fullContext = buildFullExecutionContext(
      messages,
      config,
      startTime,
      executionId,
      conversationId,
      context,
    );

    this.eventEmitter.prepareOwnerPathBases(conversationId);
    try {
      this.logger.debug('Starting execution pipeline', {
        executionId,
        conversationId,
        messageCount: messages.length,
        hasContext: !!context,
      });
      // A refusal of either kind precedes START: nothing has been announced or written.
      const turn = await this.prepareTurn(input, messages, config, fullContext);
      turn.announceStart();
      const conversationStore = turn.store;
      const roundState = newRoundState();
      // Where this turn begins in the store: the result describes the turn, not the whole history.
      let turnMessageId: string | undefined;

      try {
        turn.begin?.();
        conversationStore.addUserMessage(
          input,
          userMessageMetadata(executionId, context?.driverId, context?.turnSource),
        );
        const userMessage = conversationStore.getMessages().at(-1);
        turnMessageId = userMessage?.id;
        announceAppend(conversationStore, fullContext, executionId, conversationId);
        this.eventEmitter.emitUserMessageEvent(input, conversationId, executionId);

        await callPluginHook(
          this.plugins,
          'beforeRun',
          {
            input,
            ...(context?.metadata ? { metadata: context.metadata as TMetadata } : {}),
          },
          this.logger,
        );
        // The execution-level hook, with the ids and the conversation so far.
        const pluginExecutionContext = { executionId, conversationId };
        if (userMessage) {
          await callPluginHook(
            this.plugins,
            'onMessageAdded',
            { message: userMessage, executionContext: pluginExecutionContext },
            this.logger,
          );
        }
        for (const hookName of ['beforeExecution', 'beforeConversation'] as const) {
          await callPluginHook(
            this.plugins,
            hookName,
            { messages: conversationStore.getMessages(), executionContext: pluginExecutionContext },
            this.logger,
          );
        }

        return await turn.run({ roundState, turnMessageId });
      } catch (error) {
        if (isExecutionControlError(error)) throw error;
        // Classified from the SIGNAL and the error's own name, never from its prose. The
        // substring test that stood here returned `success: true, interrupted: true` for any provider
        // failure whose message happened to contain "abort".
        //
        // The aborted turn answers with what it committed (the partial text, marked interrupted in the
        // store) and the tools that did run — the same reading of the store a completed turn gets.
        if (isAbortFailure(error, context?.signal)) {
          return {
            ...buildFinalResult(
              conversationStore,
              executionId,
              startTime,
              roundState.toolsExecuted,
              { turnMessageId, interrupted: true },
            ),
            interrupted: true,
          };
        }
        await handleExecutionError(
          error,
          fullContext,
          startTime,
          conversationId,
          executionId,
          this.plugins,
          this.logger,
          this.eventEmitter,
        );
        // A failed result carries the error itself — never error text disguised
        // as a response. agentRun throws result.error so callers receive a rejection.
        return {
          response: '',
          messages: [],
          tokensUsed: 0,
          toolsExecuted: [],
          duration: Date.now() - startTime.getTime(),
          executionId,
          success: false,
          error: error instanceof Error ? error : new Error(String(error)),
        };
      }
    } finally {
      this.eventEmitter.resetOwnerPathBases();
    }
  }

  /** Settle what the turn's kind can be refused for, and hand the frame what it needs to run it. */
  private async prepareTurn(
    input: string,
    messages: TUniversalMessage[],
    config: IAgentConfig,
    fullContext: IExecutionContext,
  ): Promise<IPreparedTurn> {
    const { executionId, conversationId } = fullContext;
    const selected = this.aiProviders.getCurrentProvider();
    const candidate = selected
      ? this.aiProviders.getExecutionProvider(selected.provider)
      : undefined;
    if (selected && candidate && isManagedRunProvider(candidate)) {
      const prepared = await prepareManagedRun({
        input,
        messages,
        config,
        context: fullContext,
        provider: candidate,
        selected,
        conversationHistory: this.conversationHistory,
        tools: this.tools,
        eventEmitter: this.eventEmitter,
      });
      return {
        store: prepared.store,
        announceStart: prepared.announceStart,
        begin: prepared.begin,
        run: ({ roundState, turnMessageId }) =>
          runPreparedManagedTurn({
            input,
            config,
            context: fullContext,
            provider: candidate,
            turn: prepared.turn,
            selected,
            journal: prepared.journal,
            store: prepared.store,
            projectedTools: prepared.projectedTools,
            roundState,
            turnMessageId,
            toolExecutionService: this.toolExecutionService,
            plugins: this.plugins,
            logger: this.logger,
            eventEmitter: this.eventEmitter,
          }),
      };
    }

    const resolved = resolveProviderAndTools(this.aiProviders, this.tools, config);
    const store = initializeConversationStore(
      this.conversationHistory,
      conversationId!,
      messages,
      config,
      executionId,
    );
    return {
      store,
      announceStart: () =>
        this.eventEmitter.emitExecutionStartEvent(
          input,
          config,
          messages,
          resolved,
          conversationId!,
          executionId,
        ),
      run: async ({ roundState, turnMessageId }) => {
        validateProvider(resolved);

        for (const msg of store.getMessages()) {
          if (msg.role === 'assistant') {
            roundState.runningAssistantCount++;
            roundState.lastTrackedAssistantMessage = msg as IAssistantMessage;
          }
        }

        await runExecutionLoop(
          store,
          conversationId!,
          executionId,
          fullContext,
          config,
          resolved,
          roundState,
          fullContext.signal,
          {
            toolExecutionService: this.toolExecutionService,
            plugins: this.plugins,
            logger: this.logger,
            eventEmitter: this.eventEmitter,
            cacheService: this.cacheService,
          },
        );

        return finalizeExecution(
          input,
          store,
          executionId,
          fullContext.startTime,
          roundState,
          conversationId!,
          turnMessageId,
          fullContext.signal?.aborted ?? false,
          fullContext,
          this.plugins,
          this.logger,
          this.eventEmitter,
        );
      },
    };
  }

  /** Execute with streaming response */
  async *executeStream(
    input: string,
    messages: TUniversalMessage[],
    config: IAgentConfig,
    context?: Partial<IExecutionContext>,
  ): AsyncGenerator<string, ICoreExecutionResult> {
    // A streaming ENTRY into `execute`, not a second engine. Everything the turn does is
    // the turn's; this hands it a delta sink and yields what arrives.
    return yield* executeStreamFn(input, messages, config, context, this.execute.bind(this));
  }

  /** Get execution statistics from plugins */
  async getStats(): Promise<IExecutionServicePluginStats> {
    return {
      pluginCount: this.plugins.length,
      pluginNames: this.plugins.map((p) => p.name),
      historyStats: this.conversationHistory.getStats(),
    };
  }

  /** Clear all plugins */
  clearPlugins(): void {
    this.plugins = [];
    this.logger.debug('All plugins cleared');
  }
}
