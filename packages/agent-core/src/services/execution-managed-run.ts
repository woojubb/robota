import { EXECUTION_EVENTS } from './execution-constants';
import {
  assertManagedOptions,
  MANAGED_AGENT_CONFIG,
  MANAGED_MODEL_CONFIG,
  MANAGED_RUN_OPTIONS,
} from './execution-managed-preflight';
import { initializeConversationStore } from './execution-service-helpers';
import {
  ManagedProtocolError,
  ManagedTurnRefusedError,
} from '../interfaces/execution-capabilities';
import { ExecutionRecoveryError } from '../utils/execution-recovery-error';
import { toProviderError } from '../utils/provider-failure';
import type { TAgentExecutionConfig } from '../interfaces/agent';
import type { IRecoverableExecutionJournal } from '../interfaces/execution-journal';
import type {
  IManagedPreparedTurn,
  IManagedRunProvider,
  IManagedTurnAdmission,
} from '../interfaces/managed-provider';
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

/** The option tables, applied to what the turn was given and to the agent's own configuration. */
export function assertManagedOptionTables(
  provider: IManagedRunProvider,
  options: object,
  config: TAgentExecutionConfig,
): void {
  assertManagedOptions(provider, MANAGED_RUN_OPTIONS, options);
  assertManagedOptions(provider, MANAGED_AGENT_CONFIG, config);
  assertManagedOptions(provider, MANAGED_MODEL_CONFIG, config.defaultModel);
}

/** The Session turn the context carries: still claimed, not cancelled, and bound to this Session. */
export function assertManagedTurnActive(
  context: Partial<IExecutionContext>,
): IManagedTurnAdmission {
  if (!context.managedTurn || !context.sessionId || !context.signal)
    throw unavailable('Managed execution requires an active Session turn');
  context.managedTurn.assertActive();
  context.signal.throwIfAborted();
  if (context.managedTurn.binding.sessionId !== context.sessionId)
    throw unavailable('Managed connection binding belongs to a different Session');
  return context.managedTurn;
}

/** What the provider answered to a preparation: a turn it will run, or the reason it refuses. */
function preparedTurn(provider: IManagedRunProvider, value: unknown): IManagedPreparedTurn {
  const answer = (typeof value === 'object' && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  if (
    answer.kind === 'refused' &&
    (answer.reason === 'connection-ended' || answer.reason === 'provider')
  )
    throw new ManagedTurnRefusedError(provider.name, answer.reason);
  const turn = answer.kind === 'ready' ? (answer.turn as Partial<IManagedPreparedTurn>) : undefined;
  if (typeof turn?.run !== 'function')
    throw new ManagedProtocolError(provider.name, 'prepared with a value that is no preparation');
  return turn as IManagedPreparedTurn;
}

/** What a managed turn has settled before its START: the store, the journal, the tools it offers and the prepared turn. */
export interface IPreparedManagedRun {
  store: ConversationStore;
  journal: IRecoverableExecutionJournal;
  projectedTools: IToolSchema[];
  turn: IManagedPreparedTurn;
  /** The admission's begin, for the one synchronous step that commits the user message. */
  begin(): void;
  announceStart(): void;
}

/**
 * Settle everything a managed turn can be refused for, ahead of its START and changing nothing: the
 * option tables, the Session claim and its fence, the provider's selection, the journal, the
 * offered tools, the conversation and the provider's own preparation.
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
  assertManagedOptionTables(provider, context, config);
  const admission = assertManagedTurnActive(context);
  const signal = context.signal!;
  if (
    selected.provider !== config.defaultModel.provider ||
    selected.model !== config.defaultModel.model ||
    provider.name !== selected.provider
  )
    throw unavailable('Managed provider selection conflicts with the agent configuration');
  if (admission.restart !== undefined && provider.continuation.mode !== 'restartable')
    throw unavailable('Managed provider cannot attach to a saved native position');
  const prior = await journal.read(executionId);
  if (prior.length > 0) throw unavailable('Managed execution ID already has journal records');
  admission.check(input.messages);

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
    admission.binding.revision === 0
  )
    throw unavailable('Managed continuation requires a verified conversation binding');

  let preparation: unknown;
  try {
    preparation = await provider.prepare(
      structuredClone({
        history: store.getMessages(),
        prompt: input.input,
        tools: projectedTools,
        model: selected.model,
        binding: admission.binding,
        ...(admission.restart === undefined ? {} : { restart: admission.restart }),
      }),
      signal,
    );
  } catch (error) {
    signal.throwIfAborted();
    throw toProviderError(error, provider.name, 'Managed turn');
  }
  const turn = preparedTurn(provider, preparation);
  assertManagedTurnActive(context);

  return {
    store,
    journal,
    projectedTools,
    turn,
    begin: () => admission.begin(),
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
