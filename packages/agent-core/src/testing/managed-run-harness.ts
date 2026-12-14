/**
 * The host side of a managed turn (test-only): the real `ExecutionService` turn over an in-memory
 * journal, a conversation, one `act` tool and a Session-like admission, so a test drives a managed
 * provider through the same obligations a Session enforces.
 */

import { DEFAULT_ABSTRACT_EVENT_SERVICE } from '../event-service/index.js';
import type { TAgentExecutionConfig } from '../interfaces/agent.js';
import type { IEventService } from '../interfaces/event-service.js';
import type { TExecutionJournalRecord } from '../interfaces/execution-journal.js';
import type {
  IManagedTurnAdmission,
  IManagedTurnSettlement,
} from '../interfaces/managed-provider.js';
import type { TUniversalMessage } from '../interfaces/messages.js';
import type { IToolSchema } from '../interfaces/tool-schema.js';
import { AIProviders } from '../managers/ai-provider-manager.js';
import { ConversationHistory } from '../managers/conversation-history-manager.js';
import { Tools } from '../managers/tool-manager.js';
import { ExecutionService } from '../services/execution-service.js';
import type { IExecutionContext } from '../services/execution-types.js';
import type { TPluginWithHooks } from '../services/plugin-hook-dispatcher.js';
import { createScriptedManagedProvider, managedTurnInput } from './scripted-managed-provider.js';
import type { IScriptedManagedProviderOptions, TManagedStep } from './scripted-managed-provider.js';

const HARNESS_TOOL: IToolSchema = {
  name: 'act',
  description: 'Record a fixture action',
  parameters: { type: 'object', properties: { value: { type: 'number' } } },
};

export interface IManagedRunHarnessOptions extends IScriptedManagedProviderOptions {
  plugins?: TPluginWithHooks[];
  /** Committed history from earlier turns; the turn then continues a verified connection. */
  earlier?: TUniversalMessage[];
  /** The host's stated context budget; the scripted provider declares none. */
  contextMaxTokens?: number;
  /** The agent's configured idle bound in milliseconds. */
  timeout?: number;
  /** Receives the turn's execution events; defaults to the silent service. */
  eventService?: IEventService;
  /** Runs inside the `act` tool, before its effect is recorded. */
  onEffect?: (value: number) => void | Promise<void>;
  /** Replaces members of the Session-like admission, so a test can observe or refuse a step. */
  admission?: Partial<IManagedTurnAdmission>;
}

/** Drives a scripted managed provider (see `createScriptedManagedProvider`) through the host. */
export function createManagedRunHarness(
  script: readonly TManagedStep[],
  {
    plugins,
    earlier,
    contextMaxTokens,
    timeout,
    eventService,
    onEffect,
    admission,
    ...providerOptions
  }: IManagedRunHarnessOptions = {},
) {
  const { provider } = createScriptedManagedProvider(script, providerOptions);
  const records: TExecutionJournalRecord[] = [];
  // The service names each turn's execution; the journal is asked for it before anything is written.
  let executionId = '';
  const journal = {
    append: async (record: TExecutionJournalRecord) => void records.push(structuredClone(record)),
    read: async (id: string) => {
      executionId = id;
      return structuredClone(records);
    },
  };
  const abort = new AbortController();
  const settlements: IManagedTurnSettlement[] = [];
  const managedTurn: IManagedTurnAdmission = {
    binding: { ...managedTurnInput().binding, revision: earlier ? 1 : 0 },
    check: () => {},
    assertActive: () => {},
    begin: () => {},
    settle: (settlement) => void settlements.push(settlement),
    ...admission,
  };
  const config: TAgentExecutionConfig = {
    name: 'managed-harness',
    aiProviders: [],
    defaultModel: { provider: provider.name, model: 'managed-model' },
    ...(contextMaxTokens !== undefined && { contextMaxTokens }),
    ...(timeout !== undefined && { timeout }),
  };
  const events: Array<{ name: string; data: unknown }> = [];
  const context = {
    conversationId: 'conversation',
    sessionId: 'session',
    signal: abort.signal,
    executionJournal: journal,
    managedTurn,
    onExecutionEvent: (name: string, data: unknown) => events.push({ name, data }),
  } as unknown as Partial<IExecutionContext>;
  const toolEffects: number[] = [];
  const tools = new Tools({ resolveToolSearchMode: () => 'off' });
  tools.addTool(HARNESS_TOOL, async (parameters, toolContext) => {
    await toolContext!.beforeToolEffect!(parameters);
    await onEffect?.(Number(parameters.value));
    toolEffects.push(Number(parameters.value));
    return `effect:${parameters.value}`;
  });
  const conversationHistory = new ConversationHistory();
  const aiProviders = new AIProviders();
  aiProviders.addProvider(provider.name, provider);
  aiProviders.setCurrentProvider(provider.name, 'managed-model');
  const service = new ExecutionService(
    aiProviders,
    tools,
    conversationHistory,
    eventService ?? DEFAULT_ABSTRACT_EVENT_SERVICE,
  );
  for (const plugin of plugins ?? []) service.registerPlugin(plugin);
  const execute = () => service.execute('do the work', earlier ?? [], config, context);
  return {
    abort,
    /** The turn's execution ID, known once the turn has begun. */
    executionId: () => executionId,
    /** What the host handed the Session, in order: at most one per turn. */
    settlements,
    events,
    records,
    toolEffects,
    execute,
    history: () => conversationHistory.getConversationStore('conversation').getMessages(),
  };
}
