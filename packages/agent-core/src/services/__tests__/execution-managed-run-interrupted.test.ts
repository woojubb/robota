import { describe, expect, it, vi } from 'vitest';
import { readTokenUsageFromMessage } from '../../context/token-usage';
import {
  ManagedTurnInterruptedError,
  type IManagedToolReceipt,
} from '../../interfaces/managed-provider';
import {
  createManagedRunHarness,
  managedFinalReply,
  managedToolFrame as toolFrame,
} from '../../testing';
import type { TManagedStep, TManagedViolation } from '../../testing';
import { assertManagedFrameHistory } from '../execution-recovery-history';
import { recoverToolBatch } from '../execution-recovery-state';
import { readProviderCallObservation } from '../provider-call-observation';
import { sumMessagesUsage } from '../execution-usage';
import type { TPluginWithHooks } from '../plugin-hook-dispatcher';

const setup = (
  script: readonly TManagedStep[],
  plugins: TPluginWithHooks[] = [],
  violation?: TManagedViolation,
  contextMaxTokens?: number,
) =>
  createManagedRunHarness(script, {
    plugins,
    violation,
    continuation: 'live-process',
    contextMaxTokens,
  });

describe('settled managed API rejections', () => {
  const rejection = { kind: 'api-rejected', messageId: 'native-rejection' } as const;

  it('commits the usage of the rejected request on the settled-failure message', async () => {
    const f = setup([
      {
        emit: {
          kind: 'usage',
          frameId: rejection.messageId,
          usage: { promptTokens: 7, completionTokens: 0, totalTokens: 7 },
        },
      },
      { fail: { ...rejection, status: 400 } },
    ]);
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
    {},
    { status: 401 },
    { status: 429 },
    { status: '403' },
    { status: undefined },
    { status: 403, output: 'upstream detail' },
    { status: 403, [Symbol('output')]: 'upstream detail' },
  ])('refuses unsupported or unexpected evidence (%j)', async (reported) => {
    const f = setup([{ fail: { ...rejection, ...reported } as never }]);
    await expect(f.execute()).rejects.toMatchObject({
      code: 'EXECUTION_RECOVERY_REQUIRED',
      message: 'Managed provider reported an invalid terminal failure',
    });
    expect(f.settledFailures).toHaveLength(0);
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
    const f = setup([{ fail: reported as never }]);
    await expect(f.execute()).rejects.toThrow(
      'Managed provider reported an invalid terminal failure',
    );
    expect(getter).not.toHaveBeenCalled();
    expect(f.records).toEqual([]);
  });
});

describe('managed frame usage', () => {
  const triple = { promptTokens: 8, completionTokens: 2, totalTokens: 10 };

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
    const event = {
      kind: 'usage',
      frameId: 'final-frame',
      usage: { ...triple, cacheReadTokens: 3 },
    } as const;
    const f = setup(
      [
        () => {
          beforeUsage = [...calls];
        },
        { emit: event },
        { emit: event },
        () => {
          afterUsage = [...calls];
        },
      ],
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

  it('delivers each reported request once as an observation that states no cost', async () => {
    const event = { kind: 'usage', frameId: 'final-frame', usage: triple } as const;
    const f = setup([{ emit: event }, { emit: event }]);

    await expect(f.execute()).resolves.toMatchObject({ success: true });
    const observations = f.events
      .filter((entry) => entry.name === 'provider_call_completed')
      .map((entry) => readProviderCallObservation(entry.data as Record<string, unknown>));
    expect(observations).toEqual([
      {
        kind: 'managed-request',
        callId: `${f.executionId()}:final-frame`,
        executionId: f.executionId(),
        conversationId: 'conversation',
        frameId: 'final-frame',
        providerId: expect.any(String),
        modelId: 'managed-model',
        usage: { provenance: 'complete', ...triple },
        cost: { status: 'unknown', reason: 'not-reported' },
      },
    ]);
  });

  it.each([
    ['read', { cacheReadTokens: 0 }],
    ['write', { cacheWriteTokens: 0 }],
    ['legacy', {}],
  ])('preserves the %s usage convention when the token total is zero', async (_kind, cache) => {
    const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, ...cache };
    const f = setup([{ emit: { kind: 'usage', frameId: 'final-frame', usage } }]);
    await expect(f.execute()).resolves.toMatchObject({ success: true });
    expect(readTokenUsageFromMessage(f.history().at(-1)!)).toEqual(
      Object.keys(cache).length
        ? { inputTokens: 0, outputTokens: 0, totalTokens: 0, ...cache }
        : undefined,
    );
  });

  it('replays an identical frame from its saved receipts while the journal records its usage', async () => {
    const replies: Array<readonly IManagedToolReceipt[]> = [];
    const f = setup([
      { emit: { kind: 'usage', frameId: 'frame-1', usage: triple } },
      async (_input, host) => {
        const submitted = toolFrame('frame-1', [['call-1', 1]]);
        replies.push(
          ...(await Promise.all([
            host.execute(submitted),
            host.execute(structuredClone(submitted)),
          ])),
        );
        replies.push(await host.execute(structuredClone(submitted)));
      },
    ]);
    await expect(f.execute()).resolves.toMatchObject({ success: true });
    expect(f.toolEffects).toHaveLength(1);
    expect(replies).toHaveLength(3);
    expect(replies[1]).toEqual(replies[0]);
    expect(replies[2]).toEqual(replies[0]);
    const saved = f.records.find((record) => record.kind === 'managed-frame');
    expect(saved?.kind === 'managed-frame' && saved.response.metadata).toEqual({
      inputTokens: 8,
      outputTokens: 2,
      totalTokens: 10,
      usage: { totalTokens: 10, inputTokens: 8, outputTokens: 2 },
      usageProvenance: 'complete',
    });
  });

  it('keeps the usage of a frame submitted in the same step that reported it', async () => {
    const f = setup([
      async (_input, host) => {
        // A provider may submit a frame without awaiting its usage report; the report counts
        // from its call.
        const reported = host.emit({ kind: 'usage', frameId: 'frame-1', usage: triple });
        const receipts = host.execute(toolFrame('frame-1', [['call-1', 1]]));
        await Promise.all([reported, receipts]);
      },
    ]);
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
      const f = setup([
        async (_input, host) => {
          const receipts = host.execute(toolFrame('frame-1', [['call-1', 1]]));
          if (moment === 'after its receipts') await receipts;
          const refusal = host
            .emit({ kind: 'usage', frameId: 'frame-1', usage: triple })
            .then(() => managedFinalReply());
          refusal.catch(() => {});
          // The refusal stops a frame still awaiting its receipts before any effect.
          await receipts.catch(() => {});
          return refusal;
        },
      ]);
      await expect(f.execute()).rejects.toMatchObject({
        code: 'EXECUTION_RECOVERY_REQUIRED',
        message: 'Managed provider reported usage for a frame it already submitted',
      });
      expect(f.toolEffects).toHaveLength(moment === 'after its receipts' ? 1 : 0);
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
      const f = setup(
        [
          { emit: { kind: 'usage', frameId: 'frame-1', usage } },
          {
            execute: toolFrame('frame-1', [
              ['call-1', 1],
              ['call-2', 2],
            ]),
          },
          { execute: toolFrame('frame-2', [['call-3', 3]]) },
        ],
        [],
        undefined,
        200_000,
      );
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
      const batch = recoverToolBatch(f.records.slice(0, next), f.executionId(), first.callId);
      expect(() => assertManagedFrameHistory(batch, second.checkpoint.messages)).not.toThrow();
    },
  );

  it.each([
    { cacheReadTokens: -1 },
    { cacheWriteTokens: 0.5 },
    { cacheReadTokens: 5, cacheWriteTokens: 4 },
  ])('refuses impossible cache counts %o', async (cache) => {
    const f = setup([
      { emit: { kind: 'usage', frameId: 'first', usage: { ...triple, ...cache } } },
    ]);
    await expect(f.execute()).rejects.toMatchObject({
      message: 'Managed provider emitted invalid usage',
    });
    expect(f.history().map((message) => message.role)).toEqual(['user']);
  });

  it('refuses repeat usage whose cache counts changed', async () => {
    const f = setup([
      { emit: { kind: 'usage', frameId: 'first', usage: { ...triple, cacheReadTokens: 3 } } },
      { emit: { kind: 'usage', frameId: 'first', usage: { ...triple, cacheReadTokens: 5 } } },
    ]);
    await expect(f.execute()).rejects.toMatchObject({
      message: 'Managed frame usage changed between two reports',
    });
  });
});

describe('cancelled managed turn that the provider stopped cleanly', () => {
  const cutOff = { interrupt: { id: 'partial-1', content: 'half an answ' } } as const;

  it('keeps the usage of frames committed before the cancel and the cut-off reply own usage', async () => {
    const triple = { promptTokens: 8, completionTokens: 2, totalTokens: 10 };
    const f = setup([
      { emit: { kind: 'usage', frameId: 'frame-1', usage: triple } },
      { execute: toolFrame('frame-1', [['call-1', 1]]) },
      { emit: { kind: 'usage', frameId: 'frame-2', usage: triple } },
      { execute: toolFrame('frame-2', [['call-2', 2]]) },
      {
        emit: {
          kind: 'usage',
          frameId: 'partial-1',
          usage: { promptTokens: 3, completionTokens: 1, totalTokens: 4 },
        },
      },
      () => f.abort.abort(),
      cutOff,
    ]);
    const result = await f.execute();
    expect(result).toMatchObject({ success: true, interrupted: true });
    const frames = f
      .history()
      .filter((message) => message.role === 'assistant' && message.state === 'complete');
    expect(frames).toHaveLength(2);
    expect(sumMessagesUsage(frames)).toEqual({
      promptTokens: 16,
      completionTokens: 4,
      totalTokens: 20,
    });
    const interrupted = f.history().at(-1)!;
    expect(interrupted).toMatchObject({ id: 'partial-1', state: 'interrupted' });
    expect(readTokenUsageFromMessage(interrupted)).toEqual({
      inputTokens: 3,
      outputTokens: 1,
      totalTokens: 4,
    });
  });

  it('appends nothing for a blank cut-off reply but still reports the interruption', async () => {
    const f = setup([() => f.abort.abort(), { interrupt: { id: 'partial-1', content: '  ' } }]);
    const result = await f.execute();
    expect(result).toMatchObject({ success: true, interrupted: true });
    expect(f.history().map((message) => message.role)).toEqual(['user']);
    expect(f.interruptions).toHaveLength(1);
  });

  it('is only a failure when the person did not cancel the turn', async () => {
    const f = setup([{ interrupt: { id: 'partial-1', content: 'x' } }]);
    const result = await f.execute();
    expect(result.success).toBe(false);
    expect(result.error).toBeInstanceOf(ManagedTurnInterruptedError);
    expect(f.history().map((message) => message.role)).toEqual(['user']);
    expect(f.interruptions).toHaveLength(0);
  });

  it('is only a failure when a host failure other than an abort was latched', async () => {
    const f = setup([
      async (_input, host) => {
        await host.emit({ kind: 'usage', frameId: '', usage: undefined as never }).catch(() => {});
        f.abort.abort();
      },
      { interrupt: { id: 'partial-1', content: 'x' } },
    ]);
    await expect(f.execute()).rejects.toMatchObject({ code: 'EXECUTION_RECOVERY_REQUIRED' });
    expect(f.history().map((message) => message.role)).toEqual(['user']);
    expect(f.interruptions).toHaveLength(0);
  });

  it('refuses a cut-off reply that reuses a committed message identity', async () => {
    const f = setup([() => f.abort.abort(), cutOff], [], 'reused-message-identity');
    await expect(f.execute()).rejects.toMatchObject({ code: 'EXECUTION_RECOVERY_CONFLICT' });
    expect(f.history().map((message) => message.role)).toEqual(['user']);
    expect(f.interruptions).toHaveLength(0);
  });
});
