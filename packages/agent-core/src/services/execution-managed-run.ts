import { EXECUTION_EVENTS } from './execution-constants';
import {
  assertManagedOptions,
  MANAGED_AGENT_CONFIG,
  MANAGED_MODEL_CONFIG,
  MANAGED_RUN_OPTIONS,
} from './execution-managed-preflight';
import { initializeConversationStore } from './execution-service-helpers';
import { ExecutionRecoveryError } from '../utils/execution-recovery-error';
import type { TAgentExecutionConfig } from '../interfaces/agent';
import type { IRecoverableExecutionJournal } from '../interfaces/execution-journal';
import type { IManagedRunProvider } from '../interfaces/managed-provider';
import type { IToolManager } from '../interfaces/manager';
import type { TUniversalMessage } from '../interfaces/messages';
import type { IToolSchema } from '../interfaces/tool-schema';
import type {
  ConversationHistory,
  ConversationStore,
} from '../managers/conversation-history-manager';
import type { ExecutionEventEmitter } from './execution-event-emitter';
import type { IExecutionContext } from './execution-types';

export function unavailable(message: string): ExecutionRecoveryError {
  return new ExecutionRecoveryError('EXECUTION_RECOVERY_REQUIRED', message);
}

function readableJournal(context: IExecutionContext): IRecoverableExecutionJournal {
  const journal = context.executionJournal;
  if (!journal || !('read' in journal) || typeof journal.read !== 'function')
    throw unavailable('Managed execution requires a readable host journal');
  return journal as IRecoverableExecutionJournal;
}

export function assertManagedRunPreflight(
  provider: IManagedRunProvider,
  messages: readonly TUniversalMessage[],
  context: Partial<IExecutionContext>,
  config: TAgentExecutionConfig,
): void {
  if (!context.managedTurn || !context.sessionId || !context.signal)
    throw unavailable('Managed execution requires an active Session turn');
  context.managedTurn.assertActive();
  context.signal.throwIfAborted();
  if (context.managedTurn.binding.sessionId !== context.sessionId)
    throw unavailable('Managed connection binding belongs to a different Session');
  if (messages.length > 0) context.managedTurn.assertHistory(messages);
  if (
    messages.some((message) => message.role !== 'system') &&
    context.managedTurn.binding.revision === 0
  )
    throw unavailable('Managed continuation requires a verified conversation binding');
  assertManagedOptions(provider, MANAGED_RUN_OPTIONS, context);
  assertManagedOptions(provider, MANAGED_AGENT_CONFIG, config);
  assertManagedOptions(provider, MANAGED_MODEL_CONFIG, config.defaultModel);
}

/** What a managed turn has settled before its START: the store, the journal and the tools it offers. */
export interface IPreparedManagedRun {
  store: ConversationStore;
  journal: IRecoverableExecutionJournal;
  projectedTools: IToolSchema[];
  announceStart(): void;
}

/**
 * Settle everything a managed turn can be refused for, ahead of its START: the Session claim, the
 * provider's selection and configuration, the journal, the offered tools and the conversation.
 */
export async function prepareManagedRun(input: {
  input: string;
  messages: TUniversalMessage[];
  config: TAgentExecutionConfig;
  context: IExecutionContext;
  provider: IManagedRunProvider;
  selected: { provider: string; model: string };
  conversationHistory: ConversationHistory;
  tools: IToolManager;
  eventEmitter: ExecutionEventEmitter;
}): Promise<IPreparedManagedRun> {
  const { context, config, provider, selected, conversationHistory, tools, eventEmitter } = input;
  const conversationId = context.conversationId!;
  const executionId = context.executionId;
  const journal = readableJournal(context);
  assertManagedRunPreflight(provider, input.messages, context, config);
  if (
    selected.provider !== config.defaultModel.provider ||
    selected.model !== config.defaultModel.model ||
    provider.name !== selected.provider
  )
    throw unavailable('Managed provider selection conflicts with the agent configuration');
  if (
    (context.managedTurn!.restartPosition !== undefined ||
      context.managedTurn!.checkpointNativeRestart === true) &&
    provider.restartFromCheckpoint !== true
  )
    throw unavailable('Managed provider cannot attach to a saved native position');
  if (!provider.validateConfig()) throw unavailable('Managed provider configuration is invalid');
  const prior = await journal.read(executionId);
  if (prior.length > 0) throw unavailable('Managed execution ID already has journal records');
  context.managedTurn!.assertActive();

  const projectedTools = structuredClone(tools.getOfferedTools());
  if (projectedTools.length !== tools.getTools().length)
    throw unavailable('Managed execution cannot continue with a deferred tool projection');
  for (const tool of projectedTools) {
    if (!tool.description) throw unavailable(`Managed tool ${tool.name} has no description`);
  }
  const store = initializeConversationStore(
    conversationHistory,
    conversationId,
    input.messages,
    config,
    executionId,
  );
  if (
    store.getMessages().some((message) => message.role !== 'system') &&
    context.managedTurn!.binding.revision === 0
  )
    throw unavailable('Managed continuation requires a verified conversation binding');

  return {
    store,
    journal,
    projectedTools,
    announceStart: () =>
      eventEmitter.emitExecution(
        EXECUTION_EVENTS.START,
        {
          parameters: { input: input.input, provider: provider.name, model: selected.model },
          metadata: { method: 'execute', messageCount: input.messages.length },
        },
        conversationId,
        executionId,
      ),
  };
}
