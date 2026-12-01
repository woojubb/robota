import { describe, expect, it, vi } from 'vitest';
import { AbstractPlugin } from '../../abstracts/abstract-plugin';
import { DEFAULT_ABSTRACT_EVENT_SERVICE } from '../../event-service';
import type { TAgentExecutionConfig } from '../../interfaces/agent';
import type { TExecutionJournalRecord } from '../../interfaces/execution-journal';
import {
  ManagedTurnInterruptedError,
  type IManagedRunProvider,
  type IManagedTurnAdmission,
  type IManagedTurnHost,
  type IManagedTurnInput,
  type TManagedTurnResult,
} from '../../interfaces/managed-provider';
import { ConversationHistory } from '../../managers/conversation-history-manager';
import { Tools } from '../../managers/tool-manager';
import { SilentLogger } from '../../utils/logger';
import { ExecutionEventEmitter } from '../execution-event-emitter';
import { executeManagedRun } from '../execution-managed-run';
import { ToolExecutionService } from '../tool-execution-service';
import type { IExecutionContext } from '../execution-types';
import type { TPluginWithHooks } from '../plugin-hook-dispatcher';

type TRun = (input: IManagedTurnInput, host: IManagedTurnHost) => Promise<TManagedTurnResult>;

function setup(run: TRun, plugins: TPluginWithHooks[] = []) {
  const records: TExecutionJournalRecord[] = [];
  const journal = {
    append: vi.fn(async (record: TExecutionJournalRecord) => {
      records.push(structuredClone(record));
    }),
    read: vi.fn(async () => structuredClone(records)),
  };
  const abort = new AbortController();
  const onInterrupted = vi.fn();
  const managedTurn: IManagedTurnAdmission = {
    binding: {
      version: 1,
      sessionId: 'session',
      connectionId: 'connection',
      revision: 0,
      actionFrontier: [],
      frameIds: [],
    },
    assertActive: () => {},
    beforeNativeInput: () => {},
    assertHistory: () => {},
    onInterrupted,
  };
  const config: TAgentExecutionConfig = {
    name: 'managed-interrupted',
    aiProviders: [],
    defaultModel: { provider: 'managed-provider', model: 'managed-model' },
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
  const provider: IManagedRunProvider = {
    kind: 'managed-run',
    name: 'managed-provider',
    version: 'fixture',
    validateConfig: () => true,
    run,
  };
  const tools = new Tools({ resolveToolSearchMode: () => 'off' });
  const conversationHistory = new ConversationHistory();
  const execute = () =>
    executeManagedRun({
      input: 'do the work',
      messages: [],
      config,
      context,
      provider,
      selected: { provider: 'managed-provider', model: 'managed-model' },
      conversationHistory,
      tools,
      toolExecutionService: new ToolExecutionService(tools),
      plugins,
      logger: SilentLogger,
      eventEmitter: new ExecutionEventEmitter(DEFAULT_ABSTRACT_EVENT_SERVICE, SilentLogger),
    });
  return {
    abort,
    onInterrupted,
    events,
    execute,
    history: () => conversationHistory.getConversationStore('conversation').getMessages(),
  };
}

const finalReply = (): TManagedTurnResult => ({
  id: 'final-frame',
  role: 'assistant',
  content: 'done',
  timestamp: new Date(),
  state: 'complete',
});

describe('managed frame usage', () => {
  const triple = { promptTokens: 8, completionTokens: 2, totalTokens: 10 };

  it('records the cache portions of each frame once, including an explicitly reported zero', async () => {
    const f = setup(async (_input, host) => {
      const usage = { ...triple, cacheReadTokens: 3, cacheWriteTokens: 0 };
      await host.emit({ kind: 'usage', frameId: 'first', usage });
      await host.emit({ kind: 'usage', frameId: 'first', usage });
      await host.emit({ kind: 'usage', frameId: 'second', usage: triple });
      await host.emit({
        kind: 'usage',
        frameId: 'third',
        usage: { ...triple, cacheReadTokens: 5 },
      });
      return finalReply();
    });
    await expect(f.execute()).resolves.toMatchObject({ success: true });
    expect(f.history().at(-1)?.metadata?.usage).toEqual({
      promptTokens: 24,
      completionTokens: 6,
      totalTokens: 30,
      cacheReadTokens: 8,
      cacheWriteTokens: 0,
    });
  });

  it('observes each unique managed frame as unpriced without assuming a selected model rate', async () => {
    const observeCost = vi.fn();
    class CostObserver extends AbstractPlugin {
      name = 'cost-observer';
      version = 'fixture';
      override afterProviderCallCost = observeCost;
    }
    const f = setup(async (_input, host) => {
      const event = { kind: 'usage', frameId: 'first', usage: { ...triple, cacheReadTokens: 3 } } as const;
      await host.emit(event);
      await host.emit(event);
      await host.emit({ ...event, frameId: 'second' });
      return finalReply();
    }, [new CostObserver()]);

    await expect(f.execute()).resolves.toMatchObject({ success: true });
    expect(observeCost.mock.calls).toEqual([
      [{ executionId: 'execution', sessionId: 'session' }, { status: 'unknown' }],
      [{ executionId: 'execution', sessionId: 'session' }, { status: 'unknown' }],
    ]);
  });

  it.each([
    ['read', { cacheReadTokens: 0 }],
    ['write', { cacheWriteTokens: 0 }],
    ['legacy', {}],
  ])('preserves the %s usage convention when the token total is zero', async (_kind, cache) => {
    const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, ...cache };
    const f = setup(async (_input, host) => {
      await host.emit({ kind: 'usage', frameId: 'first', usage });
      return finalReply();
    });
    await expect(f.execute()).resolves.toMatchObject({ success: true });
    expect(f.history().at(-1)?.metadata?.usage).toEqual(
      Object.keys(cache).length ? usage : undefined,
    );
  });

  it.each([
    { cacheReadTokens: -1 },
    { cacheWriteTokens: 0.5 },
    { cacheReadTokens: 5, cacheWriteTokens: 4 },
  ])('refuses impossible cache counts %o', async (cache) => {
    const f = setup(async (_input, host) => {
      await host.emit({ kind: 'usage', frameId: 'first', usage: { ...triple, ...cache } });
      return finalReply();
    });
    await expect(f.execute()).rejects.toMatchObject({
      message: 'Managed provider emitted invalid usage',
    });
    expect(f.history().map((message) => message.role)).toEqual(['user']);
  });

  it('refuses repeat usage whose cache counts changed', async () => {
    const f = setup(async (_input, host) => {
      await host.emit({
        kind: 'usage',
        frameId: 'first',
        usage: { ...triple, cacheReadTokens: 3 },
      });
      await host.emit({
        kind: 'usage',
        frameId: 'first',
        usage: { ...triple, cacheReadTokens: 5 },
      });
      return finalReply();
    });
    await expect(f.execute()).rejects.toMatchObject({
      message: 'Managed frame usage changed after settlement',
    });
  });
});

describe('cancelled managed turn that the provider stopped cleanly', () => {
  it('keeps the cut-off reply as interrupted and reports the interruption once', async () => {
    const f = setup(async () => {
      f.abort.abort();
      throw new ManagedTurnInterruptedError('managed-provider', {
        id: 'partial-1',
        content: 'half an answ',
      });
    });
    const result = await f.execute();
    expect(result.success).toBe(false);
    expect(result.error).toMatchObject({ name: 'AbortError' });
    expect(result.error?.cause).toBeInstanceOf(ManagedTurnInterruptedError);
    const last = f.history().at(-1)!;
    expect(last).toMatchObject({
      id: 'partial-1',
      role: 'assistant',
      content: 'half an answ',
      state: 'interrupted',
      metadata: {
        executionId: 'execution',
        providerId: 'managed-provider',
        modelId: 'managed-model',
      },
    });
    expect(last.metadata).not.toHaveProperty('usage');
    expect(f.onInterrupted).toHaveBeenCalledOnce();
    const appended = f.events.filter(
      (event) =>
        event.name === 'history_mutation' &&
        (event.data as { message: { id: string } }).message.id === 'partial-1',
    );
    expect(appended).toHaveLength(1);
  });

  it('appends nothing for a blank cut-off reply but still reports the interruption', async () => {
    const f = setup(async () => {
      f.abort.abort();
      throw new ManagedTurnInterruptedError('managed-provider', { id: 'partial-1', content: '  ' });
    });
    const result = await f.execute();
    expect(result.success).toBe(false);
    expect(f.history().map((message) => message.role)).toEqual(['user']);
    expect(f.onInterrupted).toHaveBeenCalledOnce();
  });

  it('is only a failure when the person did not cancel the turn', async () => {
    const f = setup(async () => {
      throw new ManagedTurnInterruptedError('managed-provider', { id: 'partial-1', content: 'x' });
    });
    const result = await f.execute();
    expect(result.success).toBe(false);
    expect(result.error).toBeInstanceOf(ManagedTurnInterruptedError);
    expect(f.history().map((message) => message.role)).toEqual(['user']);
    expect(f.onInterrupted).not.toHaveBeenCalled();
  });

  it('is only a failure when a host failure other than an abort was latched', async () => {
    const f = setup(async (_input, host) => {
      await host.emit({ kind: 'usage', frameId: '', usage: undefined as never }).catch(() => {});
      f.abort.abort();
      throw new ManagedTurnInterruptedError('managed-provider', { id: 'partial-1', content: 'x' });
    });
    await expect(f.execute()).rejects.toMatchObject({ code: 'EXECUTION_RECOVERY_REQUIRED' });
    expect(f.history().map((message) => message.role)).toEqual(['user']);
    expect(f.onInterrupted).not.toHaveBeenCalled();
  });

  it('refuses a cut-off reply that reuses a committed message identity', async () => {
    const f = setup(async (input) => {
      f.abort.abort();
      throw new ManagedTurnInterruptedError('managed-provider', {
        id: input.messages.at(-1)!.id,
        content: 'half an answ',
      });
    });
    await expect(f.execute()).rejects.toMatchObject({ code: 'EXECUTION_RECOVERY_CONFLICT' });
    expect(f.history().map((message) => message.role)).toEqual(['user']);
    expect(f.onInterrupted).not.toHaveBeenCalled();
  });
});
