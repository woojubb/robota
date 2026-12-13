import { describe, expect, it, vi } from 'vitest';
import { estimateContextTokensFromMessages } from '../../context/estimation';
import { readTokenUsageFromMessage } from '../../context/token-usage';
import { DEFAULT_ABSTRACT_EVENT_SERVICE } from '../../event-service';
import type { TAgentExecutionConfig } from '../../interfaces/agent';
import type { TExecutionJournalRecord } from '../../interfaces/execution-journal';
import {
  ManagedTurnInterruptedError,
  type IManagedRunProvider,
  type IManagedToolReceipt,
  type IManagedTurnAdmission,
  type IManagedTurnHost,
  type IManagedTurnInput,
  type TManagedToolBatch,
  type TManagedTurnResult,
} from '../../interfaces/managed-provider';
import type { IToolSchema } from '../../interfaces/tool-schema';
import { ConversationHistory } from '../../managers/conversation-history-manager';
import { Tools } from '../../managers/tool-manager';
import { SilentLogger } from '../../utils/logger';
import { ExecutionEventEmitter } from '../execution-event-emitter';
import { executeManagedRun } from '../execution-managed-run';
import { assertManagedFrameHistory } from '../execution-recovery-history';
import { recoverToolBatch } from '../execution-recovery-state';
import { sumMessagesUsage } from '../execution-usage';
import { ToolExecutionService } from '../tool-execution-service';
import type { IExecutionContext } from '../execution-types';
import type { TPluginWithHooks } from '../plugin-hook-dispatcher';

type TRun = (input: IManagedTurnInput, host: IManagedTurnHost) => Promise<TManagedTurnResult>;

const schema: IToolSchema = {
  name: 'act',
  description: 'Record a fixture action',
  parameters: { type: 'object', properties: { value: { type: 'number' } } },
};

function toolFrame(id: string, calls: Array<[string, number]>): TManagedToolBatch {
  return {
    id,
    role: 'assistant',
    content: '',
    timestamp: new Date(),
    state: 'complete',
    toolCalls: calls.map(([callId, value]) => ({
      id: callId,
      type: 'function' as const,
      function: { name: 'act', arguments: JSON.stringify({ value }) },
    })) as TManagedToolBatch['toolCalls'],
  };
}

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
  const onSettledFailure = vi.fn();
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
    onSettledFailure,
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
    continuation: 'live-process',
    validateConfig: () => true,
    run,
  };
  const effects = vi.fn(async (value: number) => `effect:${value}`);
  const tools = new Tools({ resolveToolSearchMode: () => 'off' });
  tools.addTool(schema, async (parameters, toolContext) => {
    await toolContext!.beforeToolEffect!(parameters);
    return effects(Number(parameters.value));
  });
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
    onSettledFailure,
    events,
    records,
    effects,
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

describe('settled managed API rejections', () => {
  const rejection = { kind: 'api-rejected', messageId: 'native-rejection' } as const;

  it.each([
    { name: 'legacy HTTP 400', failure: rejection, status: 400 },
    { name: 'explicit HTTP 400', failure: { ...rejection, status: 400 as const }, status: 400 },
    { name: 'HTTP 403', failure: { ...rejection, status: 403 as const }, status: 403 },
    { name: 'HTTP 422', failure: { ...rejection, status: 422 as const }, status: 422 },
  ])('records $name with the fixed host message', async ({ failure, status }) => {
    const f = setup(async (_input, host) => {
      if (!host.settleFailure) throw new Error('Expected a terminal failure host');
      throw host.settleFailure(failure);
    });
    const result = await f.execute();
    const message = `The native API rejected the request (HTTP ${status}).`;
    expect(result).toMatchObject({ success: false, error: { message } });
    expect(f.onSettledFailure).toHaveBeenCalledWith(result.error);
    expect(f.history().at(-1)).toMatchObject({
      role: 'assistant',
      id: rejection.messageId,
      content: message,
      metadata: { managedTurnOutcome: 'settled-failure' },
    });
    expect(f.records).toEqual([
      {
        kind: 'managed-failure',
        recordId: 'execution:managed-failure',
        callId: 'execution:managed-failure',
        executionId: 'execution',
        providerId: 'managed-provider',
        modelId: 'managed-model',
        messageId: rejection.messageId,
      },
    ]);
  });

  it('commits the usage of the rejected request on the settled-failure message', async () => {
    const f = setup(async (_input, host) => {
      if (!host.settleFailure) throw new Error('Expected a terminal failure host');
      await host.emit({
        kind: 'usage',
        frameId: rejection.messageId,
        usage: { promptTokens: 7, completionTokens: 0, totalTokens: 7 },
      });
      throw host.settleFailure({ ...rejection, status: 400 });
    });
    await f.execute();
    expect(f.history().at(-1)).toMatchObject({
      id: rejection.messageId,
      metadata: {
        managedTurnOutcome: 'settled-failure',
        inputTokens: 7,
        outputTokens: 0,
        totalTokens: 7,
        usageProvenance: 'complete',
      },
    });
  });

  it.each([
    { status: 401 },
    { status: 429 },
    { status: '403' },
    { status: undefined },
    { status: 403, output: 'upstream detail' },
    { status: 403, [Symbol('output')]: 'upstream detail' },
  ])('refuses unsupported or unexpected evidence (%j)', async (reported) => {
    const f = setup(async (_input, host) => {
      if (!host.settleFailure) throw new Error('Expected a terminal failure host');
      throw host.settleFailure({ ...rejection, ...reported } as never);
    });
    await expect(f.execute()).rejects.toMatchObject({
      code: 'EXECUTION_RECOVERY_REQUIRED',
      message: 'Managed provider reported an invalid terminal failure',
    });
    expect(f.onSettledFailure).not.toHaveBeenCalled();
    expect(f.records).toEqual([]);
  });

  it('rejects an accessor without evaluating its upstream error', async () => {
    const getter = vi.fn(() => {
      throw new Error('upstream detail');
    });
    const reported = Object.defineProperty({ ...rejection }, 'status', {
      enumerable: true,
      get: getter,
    });
    const f = setup(async (_input, host) => {
      if (!host.settleFailure) throw new Error('Expected a terminal failure host');
      throw host.settleFailure(reported);
    });
    await expect(f.execute()).rejects.toThrow('Managed provider reported an invalid terminal failure');
    expect(getter).not.toHaveBeenCalled();
    expect(f.records).toEqual([]);
  });
});

describe('managed frame usage', () => {
  const triple = { promptTokens: 8, completionTokens: 2, totalTokens: 10 };

  it('commits each native request usage on the message that request produced', async () => {
    const f = setup(async (_input, host) => {
      const caches = [{ cacheReadTokens: 3, cacheWriteTokens: 0 }, {}, { cacheReadTokens: 5 }];
      for (const [index, cache] of caches.entries()) {
        const id = `frame-${index + 1}`;
        const event = { kind: 'usage', frameId: id, usage: { ...triple, ...cache } } as const;
        await host.emit(event);
        await host.emit(event);
        await host.execute(toolFrame(id, [[`call-${index + 1}`, index + 1]]));
      }
      await host.emit({
        kind: 'usage',
        frameId: 'final-frame',
        usage: { promptTokens: 5, completionTokens: 1, totalTokens: 6 },
      });
      return finalReply();
    });
    await expect(f.execute()).resolves.toMatchObject({ success: true });
    const turn = f.history();
    const assistants = turn.filter((message) => message.role === 'assistant');
    expect(assistants.map((message) => readTokenUsageFromMessage(message))).toEqual([
      { inputTokens: 8, outputTokens: 2, totalTokens: 10, cacheReadTokens: 3, cacheWriteTokens: 0 },
      { inputTokens: 8, outputTokens: 2, totalTokens: 10 },
      { inputTokens: 8, outputTokens: 2, totalTokens: 10, cacheReadTokens: 5 },
      { inputTokens: 5, outputTokens: 1, totalTokens: 6 },
    ]);
    expect(assistants.map((message) => message.metadata?.usageProvenance)).toEqual([
      'complete',
      'complete',
      'complete',
      'complete',
    ]);
    expect(sumMessagesUsage(turn)).toEqual({
      promptTokens: 29,
      completionTokens: 7,
      totalTokens: 36,
      cacheReadTokens: 8,
      cacheWriteTokens: 0,
    });
    // The context is the size of the last request, not the turn's spend.
    expect(estimateContextTokensFromMessages(turn)).toMatchObject({
      providerTokens: 6,
      usedTokens: 6,
    });
  });

  it('calls no plugin hook for a usage report', async () => {
    const calls: string[] = [];
    // Answers every hook name the host looks up, so a hook reached by a usage report is recorded.
    const identity: Record<string, unknown> = { name: 'hook-recorder', version: 'fixture' };
    const recorder = new Proxy(identity, {
      get: (target, key) =>
        typeof key === 'symbol' || key in target
          ? Reflect.get(target, key)
          : () => {
              calls.push(key);
            },
    }) as unknown as TPluginWithHooks;
    let beforeUsage: string[] = [];
    let afterUsage: string[] = [];
    const f = setup(
      async (_input, host) => {
        beforeUsage = [...calls];
        const event = {
          kind: 'usage',
          frameId: 'final-frame',
          usage: { ...triple, cacheReadTokens: 3 },
        } as const;
        await host.emit(event);
        await host.emit(event);
        afterUsage = [...calls];
        return finalReply();
      },
      [recorder],
    );

    await expect(f.execute()).resolves.toMatchObject({ success: true });
    expect(beforeUsage).toContain('beforeProviderCall');
    expect(afterUsage).toEqual(beforeUsage);
    expect(readTokenUsageFromMessage(f.history().at(-1)!)).toEqual({
      inputTokens: 8,
      outputTokens: 2,
      totalTokens: 10,
      cacheReadTokens: 3,
    });
  });

  it.each([
    ['read', { cacheReadTokens: 0 }],
    ['write', { cacheWriteTokens: 0 }],
    ['legacy', {}],
  ])('preserves the %s usage convention when the token total is zero', async (_kind, cache) => {
    const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, ...cache };
    const f = setup(async (_input, host) => {
      await host.emit({ kind: 'usage', frameId: 'final-frame', usage });
      return finalReply();
    });
    await expect(f.execute()).resolves.toMatchObject({ success: true });
    expect(readTokenUsageFromMessage(f.history().at(-1)!)).toEqual(
      Object.keys(cache).length
        ? { inputTokens: 0, outputTokens: 0, totalTokens: 0, ...cache }
        : undefined,
    );
  });

  it('replays an identical frame from its saved receipts while the journal records its usage', async () => {
    const replies: Array<readonly IManagedToolReceipt[]> = [];
    const f = setup(async (_input, host) => {
      await host.emit({ kind: 'usage', frameId: 'frame-1', usage: triple });
      const submitted = toolFrame('frame-1', [['call-1', 1]]);
      replies.push(
        ...(await Promise.all([host.execute(submitted), host.execute(structuredClone(submitted))])),
      );
      replies.push(await host.execute(structuredClone(submitted)));
      return finalReply();
    });
    await expect(f.execute()).resolves.toMatchObject({ success: true });
    expect(f.effects).toHaveBeenCalledOnce();
    expect(replies).toHaveLength(3);
    expect(replies[1]).toEqual(replies[0]);
    expect(replies[2]).toEqual(replies[0]);
    const saved = f.records.find((record) => record.kind === 'managed-frame');
    expect(saved?.kind === 'managed-frame' && saved.response.metadata).toEqual({
      inputTokens: 8,
      outputTokens: 2,
      usageProvenance: 'complete',
    });
  });

  it('keeps the usage of a frame submitted in the same step that reported it', async () => {
    const f = setup(async (_input, host) => {
      // A provider may submit a frame without awaiting its usage report; the report counts
      // from its call.
      const reported = host.emit({ kind: 'usage', frameId: 'frame-1', usage: triple });
      const receipts = host.execute(toolFrame('frame-1', [['call-1', 1]]));
      await Promise.all([reported, receipts]);
      return finalReply();
    });
    await expect(f.execute()).resolves.toMatchObject({ success: true });
    const frame = f
      .history()
      .find((message) => message.role === 'assistant' && message.toolCalls?.length);
    expect(frame && readTokenUsageFromMessage(frame)).toEqual({
      inputTokens: 8,
      outputTokens: 2,
      totalTokens: 10,
    });
  });

  it.each(['after its receipts', 'while it awaits its receipts'])(
    'refuses usage reported for a submitted frame %s',
    async (moment) => {
      const f = setup(async (_input, host) => {
        const receipts = host.execute(toolFrame('frame-1', [['call-1', 1]]));
        if (moment === 'after its receipts') await receipts;
        const refusal = host
          .emit({ kind: 'usage', frameId: 'frame-1', usage: triple })
          .then(finalReply);
        refusal.catch(() => {});
        // The refusal stops a frame still awaiting its receipts before any effect.
        await receipts.catch(() => {});
        return refusal;
      });
      await expect(f.execute()).rejects.toMatchObject({
        code: 'EXECUTION_RECOVERY_REQUIRED',
        message: 'Managed provider reported usage for a frame it already submitted',
      });
      expect(f.effects).toHaveBeenCalledTimes(moment === 'after its receipts' ? 1 : 0);
      expect(f.history().some((message) => message.id === 'final-frame')).toBe(false);
    },
  );

  it.each([
    {
      size: 'near the window',
      usage: { promptTokens: 190_000, completionTokens: 1_000, totalTokens: 191_000 },
      omitted: true,
    },
    { size: 'small', usage: triple, omitted: false },
  ])(
    'floors the tool results of a frame whose usage is $size identically on replay',
    async ({ usage, omitted }) => {
      const f = setup(async (_input, host) => {
        await host.emit({ kind: 'usage', frameId: 'frame-1', usage });
        await host.execute(
          toolFrame('frame-1', [
            ['call-1', 1],
            ['call-2', 2],
          ]),
        );
        await host.execute(toolFrame('frame-2', [['call-3', 3]]));
        return finalReply();
      });
      await expect(f.execute()).resolves.toMatchObject({ success: true });
      const isOmitted = (message: { metadata?: Record<string, unknown> }) =>
        message.metadata?.resultOmitted === true;
      const results = f.history().filter((message) => message.role === 'tool');
      expect(results.map(isOmitted)).toEqual([false, omitted, false]);
      // The next frame's commit re-derives the settled results from the saved first frame.
      const next = f.records.findIndex(
        (record) => record.kind === 'managed-frame' && record.response.id === 'frame-2',
      );
      const first = f.records[0];
      const second = f.records[next];
      if (first?.kind !== 'managed-frame' || second?.kind !== 'managed-frame')
        throw new Error('Expected two journaled frames');
      const settled = second.checkpoint.messages.filter((message) => message.role === 'tool');
      expect(settled.map(isOmitted)).toEqual([false, omitted]);
      const batch = recoverToolBatch(f.records.slice(0, next), 'execution', first.callId);
      expect(() => assertManagedFrameHistory(batch, second.checkpoint.messages)).not.toThrow();
    },
  );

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
      message: 'Managed frame usage changed between two reports',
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

  it('keeps the usage of frames committed before the cancel and the cut-off reply own usage', async () => {
    const triple = { promptTokens: 8, completionTokens: 2, totalTokens: 10 };
    const f = setup(async (_input, host) => {
      for (const [index, id] of ['frame-1', 'frame-2'].entries()) {
        await host.emit({ kind: 'usage', frameId: id, usage: triple });
        await host.execute(toolFrame(id, [[`call-${index + 1}`, index + 1]]));
      }
      await host.emit({
        kind: 'usage',
        frameId: 'partial-1',
        usage: { promptTokens: 3, completionTokens: 1, totalTokens: 4 },
      });
      f.abort.abort();
      throw new ManagedTurnInterruptedError('managed-provider', {
        id: 'partial-1',
        content: 'half an answ',
      });
    });
    const result = await f.execute();
    expect(result.error).toMatchObject({ name: 'AbortError' });
    const frames = f
      .history()
      .filter((message) => message.role === 'assistant' && message.state === 'complete');
    expect(frames).toHaveLength(2);
    expect(sumMessagesUsage(frames)).toEqual({
      promptTokens: 16,
      completionTokens: 4,
      totalTokens: 20,
    });
    const cutOff = f.history().at(-1)!;
    expect(cutOff).toMatchObject({ id: 'partial-1', state: 'interrupted' });
    expect(readTokenUsageFromMessage(cutOff)).toEqual({
      inputTokens: 3,
      outputTokens: 1,
      totalTokens: 4,
    });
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
