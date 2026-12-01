import { EXECUTION_EVENTS } from './execution-constants';
import {
  type IResolvedProviderInfo,
  type IExecutionContext,
  ID_RADIX,
  ID_RANDOM_LENGTH,
} from './execution-types';
import { callPluginHook } from './plugin-hook-dispatcher';
import { type ConversationStore } from '../managers/conversation-history-manager';

import type { ExecutionEventEmitter } from './execution-event-emitter';
import type { TPluginWithHooks } from './plugin-hook-dispatcher';
import { isManagedRunProvider, ManagedRunUnavailableError } from '../interfaces/managed-provider';
import type {
  TAgentExecutionConfig as IAgentConfig,
  IAssistantMessage,
  IToolMessage,
} from '../interfaces/agent';
import type { IAIProviderManager } from '../interfaces/manager';
import type { IToolManager } from '../interfaces/manager';
import type { TUniversalMessage } from '../interfaces/messages';
import type { IChatOptions, IToolSchema, TToolChoice } from '../interfaces/provider';
import type { IResponseFormatConfig } from '../interfaces/response-format';
import type { ILogger } from '../utils/logger';

/**
 * Map the config-level response format onto provider chat options (`json_schema` requires the schema payload; `text`/`json_object` carry type only).
 */
export function buildChatResponseFormat(
  responseFormat: IResponseFormatConfig | undefined,
): IChatOptions['responseFormat'] | undefined {
  if (!responseFormat?.type) {
    return undefined;
  }
  if (responseFormat.type === 'json_schema') {
    if (!responseFormat.schema) {
      throw new Error("responseFormat.schema is required when type is 'json_schema'.");
    }
    return {
      type: 'json_schema',
      schema: responseFormat.schema,
      ...(responseFormat.name && { name: responseFormat.name }),
    };
  }
  return { type: responseFormat.type };
}

/**
 * Resolve the effective tool-invocation directive for a given execution round.
 * Forcing directives (`'required'` / `{ tool }`) apply to the run's FIRST model call only;
 * follow-up rounds (after tool results) revert to `'auto'` so the model can consume the
 * results and finish — a persistent force would re-trigger the tool every round and the run
 * could never produce a final answer. `'auto'`/`'none'` persist across rounds.
 */
export function resolveToolChoiceForRound(
  toolChoice: TToolChoice | undefined,
  round: number,
): TToolChoice | undefined {
  if (toolChoice === undefined || round <= 1) {
    return toolChoice;
  }
  if (toolChoice === 'required' || typeof toolChoice === 'object') {
    return 'auto';
  }
  return toolChoice;
}

/**
 * Validate a tool-invocation directive against the invocation's tool list.
 * Forcing semantics (`'required'` / `{ tool: name }`) demand tools to force — a missing
 * tool list or an unknown name is a caller contract violation and throws immediately.
 */
export function assertToolChoiceValid(
  toolChoice: TToolChoice | undefined,
  tools: IToolSchema[] | undefined,
): void {
  if (toolChoice === undefined || toolChoice === 'auto' || toolChoice === 'none') {
    return;
  }
  const names = (tools ?? []).map((tool) => tool.name);
  if (toolChoice === 'required') {
    if (names.length === 0) {
      throw new Error("toolChoice 'required' needs at least one tool, but the run has none.");
    }
    return;
  }
  if (!names.includes(toolChoice.tool)) {
    throw new Error(
      `toolChoice requests tool "${toolChoice.tool}" which is not available for this run. ` +
        `Available tools: ${names.length > 0 ? names.join(', ') : '(none)'}`,
    );
  }
}

/**
 * Resolve the current AI provider and available tools from managers.
 * Pure function — no class instance needed.
 */
export function resolveProviderAndTools(
  aiProviders: IAIProviderManager,
  tools: IToolManager,
  config: IAgentConfig,
): IResolvedProviderInfo {
  const currentInfo = aiProviders.getCurrentProvider();
  const provider = currentInfo ? aiProviders.getProvider(currentInfo.provider) : null;
  if (!currentInfo || !currentInfo.provider || !provider) {
    throw new Error('[EXECUTION] Provider is required');
  }
  if (
    currentInfo.provider !== config.defaultModel.provider ||
    currentInfo.model !== config.defaultModel.model
  ) {
    throw new Error('[EXECUTION] Provider selection conflicts with the agent configuration');
  }
  if (isManagedRunProvider(provider)) throw new ManagedRunUnavailableError(provider.name);
  const registeredTools = tools.getTools();
  const aiProviderInfo = {
    providerName: currentInfo.provider,
    model: config.defaultModel.model,
    temperature: config.defaultModel.temperature,
    maxTokens: config.defaultModel.maxTokens,
  };
  const toolsInfo = registeredTools.map((tool) => {
    if (!tool.description || tool.description.length === 0) {
      throw new Error(`[EXECUTION] Tool "${tool.name}" is missing description`);
    }
    return {
      name: tool.name,
      description: tool.description,
      parameters: Object.keys(tool.parameters.properties ?? {}),
    };
  });
  const readAvailableTools = (): IToolSchema[] => tools.getOfferedTools();
  const deferredTools = tools;
  return { provider, currentInfo, aiProviderInfo, toolsInfo, readAvailableTools, deferredTools };
}

/**
 * Validate that the resolved provider is usable.
 */
export function validateProvider(resolved: IResolvedProviderInfo): void {
  if (!resolved.currentInfo) throw new Error('No AI provider configured');
  if (!resolved.provider)
    throw new Error(`AI provider '${resolved.currentInfo.provider}' not found`);
  if (typeof resolved.provider.chat !== 'function') {
    throw new Error('Provider must have chat method to support execution');
  }
}

/**
 * Initialize or restore a conversation store for the given conversation.
 */
export function initializeConversationStore(
  conversationHistory: { getConversationStore: (id: string) => ConversationStore },
  conversationId: string,
  messages: TUniversalMessage[],
  config: IAgentConfig,
  executionId: string,
): ConversationStore {
  const session = conversationHistory.getConversationStore(conversationId);
  // Restore prior CONVERSATION content (user/assistant/tool) when this store has none yet. Keying off
  // conversation content (not getMessageCount) lets a system prompt injected before the first run
  // coexist with restore. Persisted `system` messages are intentionally NOT restored: the
  // system prompt is injected fresh from config.systemMessage below, which is a resume-time staleness
  // refresh (the rebuilt prompt reflects the current cwd/AGENTS.md/CLAUDE.md and tools).
  const hasConversationContent = session.getMessages().some((m) => m.role !== 'system');
  if (!hasConversationContent && messages.length > 0) {
    for (const msg of messages) {
      if (msg.role === 'user') {
        session.addUserMessage(msg.content, msg.metadata, msg.parts);
      } else if (msg.role === 'assistant') {
        session.addAssistantMessage(
          msg.content,
          (msg as IAssistantMessage).toolCalls,
          msg.metadata,
          msg.parts,
        );
      } else if (msg.role === 'tool') {
        const toolName = msg.metadata?.['toolName'];
        if (typeof toolName !== 'string' || toolName.length === 0) {
          throw new Error('[EXECUTION] Tool message missing toolName metadata');
        }
        session.addToolMessageWithId(
          msg.content,
          (msg as IToolMessage).toolCallId,
          toolName,
          msg.metadata,
          msg.parts,
        );
      }
      // `system` messages are skipped — the system prompt is established below from config, not the
      // restored log.
    }
  }
  // Inject the system prompt into the session log ONCE — only when the log has no system message yet
  // (session start, or the first turn after resume). Thereafter the log is reused as-is; the prompt
  // is never re-attached per turn. Live changes (persona, self-verification, AGENTS.md/CLAUDE.md
  // staleness refresh) update the head in place via ConversationAgent.updateSystemPrompt, which keeps
  // config.systemMessage and the log head in sync (see agent-core SPEC → System Prompt).
  const hasSystemMessage = session.getMessages().some((m) => m.role === 'system');
  if (config.systemMessage && !hasSystemMessage) {
    session.setSystemPrompt(config.systemMessage, { executionId });
  }
  return session;
}

/**
 * Handle a non-abort error from the execution pipeline:
 * fires onError plugin hook and emits the error event.
 */
export async function handleExecutionError(
  error: unknown,
  fullContext: IExecutionContext,
  startTime: Date,
  conversationId: string,
  executionId: string,
  plugins: TPluginWithHooks[],
  logger: ILogger,
  eventEmitter: ExecutionEventEmitter,
): Promise<void> {
  const duration = Date.now() - startTime.getTime();
  const normalizedError = error instanceof Error ? error : new Error(String(error));
  await callPluginHook(
    plugins,
    'onError',
    {
      error: normalizedError,
      executionContext: convertExecutionContextToPluginFormat(fullContext),
    },
    logger,
  );
  logger.error('Execution pipeline failed', {
    executionId,
    conversationId,
    duration,
    error: error instanceof Error ? error.message : String(error),
  });
  eventEmitter.emitExecution(
    EXECUTION_EVENTS.ERROR,
    {
      error: error instanceof Error ? error.message : String(error),
      metadata: { method: 'execute', success: false, duration },
    },
    conversationId,
    executionId,
  );
}

/**
 * Generate a unique execution ID.
 */
export function generateExecutionId(): string {
  return `exec_${Date.now()}_${Math.random().toString(ID_RADIX).substr(2, ID_RANDOM_LENGTH)}`;
}

/**
 * Assert that a conversationId is present and non-empty, throwing with context label.
 */
export function requireConversationId(
  context: { conversationId?: string } | undefined,
  label: string,
): string {
  if (!context?.conversationId || context.conversationId.length === 0) {
    throw new Error(`[EXECUTION] conversationId is required for ${label}`);
  }
  return context.conversationId;
}

export function buildFullExecutionContext(
  messages: TUniversalMessage[],
  config: IAgentConfig,
  startTime: Date,
  executionId: string,
  conversationId: string,
  context?: Partial<IExecutionContext>,
): IExecutionContext {
  return {
    messages,
    config,
    startTime,
    executionId,
    conversationId,
    ...(context?.sessionId && { sessionId: context.sessionId }),
    ...(context?.budgetSessionId && { budgetSessionId: context.budgetSessionId }),
    ...(context?.userId && { userId: context.userId }),
    ...(context?.metadata && { metadata: context.metadata }),
    ...(context?.signal && { signal: context.signal }),
    awaitProviderSettlement: context?.awaitProviderSettlement,
    ...(context?.onTextDelta && { onTextDelta: context.onTextDelta }),
    ...(context?.onThinkingDelta && { onThinkingDelta: context.onThinkingDelta }),
    ...(context?.onExecutionEvent && { onExecutionEvent: context.onExecutionEvent }),
    ...(context?.executionJournal && { executionJournal: context.executionJournal }),
    ...(context?.managedTurn && { managedTurn: context.managedTurn }),
    ...(context?.maxExecutionRounds !== undefined && {
      maxExecutionRounds: context.maxExecutionRounds,
    }),
    ...(context?.maxSameToolInputs !== undefined && {
      maxSameToolInputs: context.maxSameToolInputs,
    }),
    ...(context?.allowToolOnlyCompletion !== undefined && {
      allowToolOnlyCompletion: context.allowToolOnlyCompletion,
    }),
    ...(context?.maxTokens !== undefined && { maxTokens: context.maxTokens }),
    ...(context?.temperature !== undefined && { temperature: context.temperature }),
    ...(context?.toolChoice !== undefined && { toolChoice: context.toolChoice }),
    ...(context?.withholdHostedTools === true && { withholdHostedTools: true }),
    ...(context?.ephemeralSystemContext !== undefined && {
      ephemeralSystemContext: context.ephemeralSystemContext,
    }),
    ...(context?.traceContext !== undefined && { traceContext: context.traceContext }),
  };
}

/**
 * Convert an IExecutionContext to the flat record format expected by plugin hooks.
 */
function convertExecutionContextToPluginFormat(
  context: IExecutionContext,
): Record<string, string | number | boolean> {
  const conversationId = requireConversationId(context, 'plugin-context');
  const payload: Record<string, string | number | boolean> = {
    conversationId,
    executionId: context.executionId,
    startTime: context.startTime.toISOString(),
    messageCount: context.messages.length,
  };
  if (context.sessionId) payload.sessionId = context.sessionId;
  if (context.userId) payload.userId = context.userId;
  return payload;
}
