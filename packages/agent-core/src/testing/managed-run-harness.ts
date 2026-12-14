/**
 * The host side of a managed turn (test-only): the real `executeManagedRun` over an in-memory
 * journal, a conversation, one `act` tool and a Session-like admission, so a test drives a managed
 * provider through the same obligations a Session enforces.
 */

import { DEFAULT_ABSTRACT_EVENT_SERVICE } from '../event-service/index.js';
import type { TAgentExecutionConfig } from '../interfaces/agent.js';
import type { TExecutionJournalRecord } from '../interfaces/execution-journal.js';
import type { IManagedTurnAdmission } from '../interfaces/managed-provider.js';
import type { TUniversalMessage } from '../interfaces/messages.js';
import type { IToolSchema } from '../interfaces/tool-schema.js';
import { ConversationHistory } from '../managers/conversation-history-manager.js';
import { Tools } from '../managers/tool-manager.js';
import { ExecutionEventEmitter } from '../services/execution-event-emitter.js';
import { executeManagedRun } from '../services/execution-managed-run.js';
import type { IExecutionContext } from '../services/execution-types.js';
import type { TPluginWithHooks } from '../services/plugin-hook-dispatcher.js';
import { ToolExecutionService } from '../services/tool-execution-service.js';
import { SilentLogger } from '../utils/logger.js';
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
}

/** Drives a scripted managed provider (see `createScriptedManagedProvider`) through the host. */
export function createManagedRunHarness(
  script: readonly TManagedStep[],
  { plugins, earlier, contextMaxTokens, ...providerOptions }: IManagedRunHarnessOptions = {},
) {
  const { provider } = createScriptedManagedProvider(script, providerOptions);
  const records: TExecutionJournalRecord[] = [];
  const journal = {
    append: async (record: TExecutionJournalRecord) => void records.push(structuredClone(record)),
    read: async () => structuredClone(records),
  };
  const abort = new AbortController();
  const interruptions: true[] = [];
  const settledFailures: Error[] = [];
  const managedTurn: IManagedTurnAdmission = {
    binding: { ...managedTurnInput().binding, revision: earlier ? 1 : 0 },
    assertActive: () => {},
    beforeNativeInput: () => {},
    assertHistory: () => {},
    onInterrupted: () => void interruptions.push(true),
    onSettledFailure: (error) => void settledFailures.push(error),
  };
  const config: TAgentExecutionConfig = {
    name: 'managed-harness',
    aiProviders: [],
    defaultModel: { provider: provider.name, model: 'managed-model' },
    ...(contextMaxTokens !== undefined && { contextMaxTokens }),
  };
  const events: Array<{ name: string; data: unknown }> = [];
  const context = {
    conversationId: 'conversation',
    executionId: 'execution',
    sessionId: 'session',
    startTime: new Date(),
    messages: [],
    config,
    signal: abort.signal,
    executionJournal: journal,
    managedTurn,
    onExecutionEvent: (name: string, data: unknown) => events.push({ name, data }),
  } as unknown as IExecutionContext;
  const toolEffects: number[] = [];
  const tools = new Tools({ resolveToolSearchMode: () => 'off' });
  tools.addTool(HARNESS_TOOL, async (parameters, toolContext) => {
    await toolContext!.beforeToolEffect!(parameters);
    toolEffects.push(Number(parameters.value));
    return `effect:${parameters.value}`;
  });
  const conversationHistory = new ConversationHistory();
  const execute = () =>
    executeManagedRun({
      input: 'do the work',
      messages: earlier ?? [],
      config,
      context,
      provider,
      selected: { provider: provider.name, model: 'managed-model' },
      conversationHistory,
      tools,
      toolExecutionService: new ToolExecutionService(tools),
      plugins: plugins ?? [],
      logger: SilentLogger,
      eventEmitter: new ExecutionEventEmitter(DEFAULT_ABSTRACT_EVENT_SERVICE, SilentLogger),
    });
  return {
    abort,
    interruptions,
    settledFailures,
    events,
    records,
    toolEffects,
    execute,
    history: () => conversationHistory.getConversationStore('conversation').getMessages(),
  };
}
