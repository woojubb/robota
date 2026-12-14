import { describe, expect, it, vi } from 'vitest';
import { ConversationAgent } from '../../core/conversation-agent';
import { ObservableEventService } from '../../event-service/event-service';
import type {
  IRecoverableExecutionJournal,
  TExecutionJournalRecord,
} from '../../interfaces/execution-journal';
import type { IManagedTurnAdmission } from '../../interfaces/managed-provider';
import {
  createManagedRunHarness,
  createScriptedManagedProvider,
  managedToolFrame,
  managedTurnInput,
} from '../../testing';
import { EXECUTION_EVENT_PREFIX, EXECUTION_EVENTS } from '../execution-constants';
import type { TPluginWithHooks } from '../plugin-hook-dispatcher';

const EXECUTION_ERROR = `${EXECUTION_EVENT_PREFIX}.${EXECUTION_EVENTS.ERROR}`;
const EXECUTION_START = `${EXECUTION_EVENT_PREFIX}.${EXECUTION_EVENTS.START}`;

function recorder(calls: string[]): TPluginWithHooks {
  // Answers every hook name the host looks up, so each hook a turn reaches is recorded.
  const identity: Record<string, unknown> = { name: 'hook-recorder', version: 'fixture' };
  return new Proxy(identity, {
    get: (target, key) =>
      typeof key === 'symbol' || key in target
        ? Reflect.get(target, key)
        : () => {
            calls.push(key);
          },
  }) as unknown as TPluginWithHooks;
}

function observed() {
  const names: string[] = [];
  const service = new ObservableEventService();
  service.subscribe((event) => void names.push(event));
  return { service, names };
}

describe('a managed turn inside the turn frame', () => {
  it('announces a failed turn once: the error hook and the execution error event', async () => {
    const hooks: string[] = [];
    const { service, names } = observed();
    const f = createManagedRunHarness(
      [
        () => {
          throw new Error('native process crashed');
        },
      ],
      { plugins: [recorder(hooks)], eventService: service },
    );

    const result = await f.execute();

    expect(result).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('native process crashed') },
    });
    expect(hooks.filter((hook) => hook === 'onError')).toHaveLength(1);
    expect(names.filter((name) => name === EXECUTION_ERROR)).toHaveLength(1);
    expect(names.filter((name) => name === EXECUTION_START)).toHaveLength(1);
  });

  it('refuses before START: nothing is announced and nothing is written', async () => {
    const hooks: string[] = [];
    const { service, names } = observed();
    const f = createManagedRunHarness([], { plugins: [recorder(hooks)], eventService: service });
    f.abort.abort();

    await expect(f.execute()).rejects.toMatchObject({ name: 'AbortError' });

    expect(names.filter((name) => name === EXECUTION_START)).toHaveLength(0);
    expect(hooks).toEqual([]);
    expect(f.history()).toEqual([]);
    expect(f.records).toEqual([]);
  });

  it('reports a live batch to the turn observers once, and announces each message once', async () => {
    const f = createManagedRunHarness([{ execute: managedToolFrame('frame-1', [['call-1', 1]]) }]);

    await expect(f.execute()).resolves.toMatchObject({ success: true });

    const named = (name: string) => f.events.filter((event) => event.name === name);
    expect(named('tool_batch_started')).toHaveLength(1);
    expect(named('tool_execution_request')).toHaveLength(1);
    expect(named('tool_execution_result')).toHaveLength(1);
    const appended = named('history_mutation').map(
      (event) => (event.data as { index: number }).index,
    );
    expect(appended).toEqual(f.history().map((_message, index) => index));
  });

  it('resolves a cancelled turn for the agent with its signal aborted', async () => {
    const controller = new AbortController();
    const { provider } = createScriptedManagedProvider(
      [() => controller.abort(), { interrupt: { id: 'partial-1', content: 'half an answer' } }],
      { continuation: 'live-process' },
    );
    const agent = new ConversationAgent({
      name: 'managed-cancel',
      aiProviders: [provider],
      defaultModel: { provider: provider.name, model: 'managed-model' },
    });
    const records: TExecutionJournalRecord[] = [];
    const journal: IRecoverableExecutionJournal = {
      append: async (record) => void records.push(structuredClone(record)),
      read: async () => structuredClone(records),
    };
    const interrupted = vi.fn();
    const managedTurn: IManagedTurnAdmission = {
      binding: managedTurnInput().binding,
      assertActive: () => {},
      beforeNativeInput: () => {},
      assertHistory: () => {},
      settle: interrupted,
    };
    try {
      const reply = await agent.run('do the work', {
        signal: controller.signal,
        sessionId: 'session',
        managedTurn,
        executionJournal: journal,
      });

      expect(reply).toBe('half an answer');
      expect(controller.signal.aborted).toBe(true);
      expect(interrupted).toHaveBeenCalledTimes(1);
    } finally {
      await agent.destroy();
    }
  });
});
