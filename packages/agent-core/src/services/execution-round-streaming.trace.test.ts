import { afterEach, describe, expect, it, vi } from 'vitest';

import { callProviderWithCache } from './execution-round-provider.js';
import { callRoundProviderWithEvents } from './execution-round-streaming.js';
import { readProviderCallObservation } from './provider-call-observation.js';
import type { IProviderCallStatement } from '../interfaces/provider-settlement';

vi.mock('./execution-round-provider.js', () => ({ callProviderWithCache: vi.fn() }));

function runProviderCall() {
  const events: Array<{ name: string; data: Record<string, unknown> }> = [];
  const store = {
    getPendingContent: () => 'private response',
    discardPending: vi.fn(),
    commitAssistant: vi.fn(),
    addAssistantMessage: vi.fn(),
    getMessages: () => [],
  };
  const context = {
    conversationId: 'private-conversation',
    onExecutionEvent: (name: string, data: Record<string, unknown>) => events.push({ name, data }),
  };
  const call = () =>
    callRoundProviderWithEvents(
      [],
      { defaultModel: { model: 'private-model' } } as never,
      {
        provider: {},
        currentInfo: { provider: 'private-provider' },
        aiProviderInfo: { model: 'private-model' },
      } as never,
      undefined,
      context as never,
      store as never,
      2,
      'private-execution',
      'observation-1',
      { error: vi.fn(), warn: vi.fn() } as never,
      vi.fn(),
      vi.fn(),
    );
  return { call, events, store };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('provider-call completion observations', () => {
  it('emits one content-free lifecycle for an attempted provider round', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-01-01T00:00:00.000Z') });
    const response = { role: 'assistant', content: 'private response' };
    vi.mocked(callProviderWithCache).mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 40);
      return response as never;
    });
    const { call, events } = runProviderCall();
    const result = await call();

    const completions = events.filter((event) => event.name === 'provider_call_completed');
    expect(completions).toHaveLength(1);
    expect(result).toBe(response);
    expect(completions[0]!.data).toMatchObject({
      kind: 'call',
      executionId: 'private-execution',
      source: { kind: 'round', round: 2 },
      outcome: 'success',
      startedAt: '2026-01-01T00:00:00.000Z',
      endedAt: '2026-01-01T00:00:00.040Z',
    });
    expect(JSON.stringify(completions[0]!.data)).not.toMatch(
      /private response|private-model|private-provider/,
    );
  });

  /** An adapter that answers `response` and, when given, states `statement` for the request. */
  const answering =
    (response: object, statement?: IProviderCallStatement) =>
    async (...args: Parameters<typeof callProviderWithCache>) => {
      await args[7]?.invoke(
        async (_messages, options) => {
          if (statement !== undefined) options.onSettlement?.(statement);
          return response as never;
        },
        [],
        { model: 'private-model' },
      );
      return response as never;
    };

  it('marks an actual SDK call with a stable id and the usage its adapter stated', async () => {
    const response = { role: 'assistant', content: 'private response' };
    vi.mocked(callProviderWithCache).mockImplementation(
      answering(response, {
        usage: {
          promptTokens: 100,
          completionTokens: 50,
          totalTokens: 150,
          cacheReadTokens: 60,
          cacheWriteTokens: 30,
        },
        cost: { status: 'unknown', reason: 'no-rate' },
      }),
    );
    const { call, events } = runProviderCall();
    await call();
    const completion = events.find((event) => event.name === 'provider_call_completed')!.data;
    expect(completion).toMatchObject({
      disposition: 'invoked',
      usage: {
        provenance: 'complete',
        promptTokens: 100,
        completionTokens: 50,
        totalTokens: 150,
        cacheReadTokens: 60,
        cacheWriteTokens: 30,
      },
      cost: { status: 'unknown', reason: 'no-rate' },
    });
    expect(typeof completion['callId']).toBe('string');
    expect(readProviderCallObservation(completion)).toEqual(completion);
    expect(JSON.stringify(completion)).not.toContain('private response');
  });

  it('carries the charge an adapter stated only for an invoked call', async () => {
    const reply = { role: 'assistant', content: 'private response' };
    const statement: IProviderCallStatement = {
      usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 },
      cost: { status: 'billed', amountMicroUsd: 0 },
    };
    for (const { statements, disposition, expected } of [
      {
        statements: statement,
        disposition: 'invoked',
        expected: { status: 'billed', amountMicroUsd: 0 },
      },
      { statements: statement, disposition: 'cache-hit', expected: undefined },
      {
        statements: undefined,
        disposition: 'invoked',
        expected: { status: 'unknown', reason: 'not-reported' },
      },
    ] as const) {
      vi.mocked(callProviderWithCache).mockImplementation(async (...args) => {
        if (disposition === 'invoked') return answering(reply, statements)(...args);
        await args[7]?.answeredFromCache(reply as never);
        return reply as never;
      });
      const { call, events } = runProviderCall();
      await call();
      const completions = events.filter((event) => event.name === 'provider_call_completed');
      expect(completions).toHaveLength(1);
      expect(completions[0]?.data['cost']).toEqual(expected);
    }
  });

  it('carries the request ID an adapter stated only for an invoked call', async () => {
    const response = { role: 'assistant', content: 'private response' };
    vi.mocked(callProviderWithCache).mockImplementation(
      answering(response, {
        cost: { status: 'unknown', reason: 'no-rate' },
        requestId: 'req_abc123',
      }),
    );
    const { call, events } = runProviderCall();
    await call();
    const completion = events.find((event) => event.name === 'provider_call_completed')!.data;
    expect(completion['requestId']).toBe('req_abc123');
  });

  it('never reads a request ID or usage the reply merely carries', async () => {
    const response = {
      role: 'assistant',
      content: 'private response',
      metadata: {
        providerRequestId: 'req_should_not_appear',
        inputTokens: 5,
        usageProvenance: 'complete',
      },
    };
    vi.mocked(callProviderWithCache).mockImplementation(answering(response));
    const { call, events } = runProviderCall();
    await call();
    const completion = events.find((event) => event.name === 'provider_call_completed')!.data;
    expect(completion['requestId']).toBeUndefined();
    expect(completion['usage']).toEqual({ provenance: 'absent' });
    expect(completion['cost']).toEqual({ status: 'unknown', reason: 'not-reported' });
  });

  it('does not call a cache hit or preflight refusal an SDK invocation', async () => {
    vi.mocked(callProviderWithCache).mockImplementation(async (...args) => {
      const reply = { role: 'assistant', content: 'private response' } as never;
      await args[7]?.answeredFromCache(reply);
      return reply;
    });
    const cache = runProviderCall();
    await cache.call();
    expect(
      cache.events.find((event) => event.name === 'provider_call_completed')!.data,
    ).toMatchObject({
      disposition: 'cache-hit',
    });
    expect(
      cache.events.find((event) => event.name === 'provider_call_completed')?.data,
    ).not.toHaveProperty('usage');

    vi.mocked(callProviderWithCache).mockRejectedValueOnce(new Error('preflight'));
    const refused = runProviderCall();
    await refused.call();
    expect(
      refused.events.find((event) => event.name === 'provider_call_completed')!.data,
    ).toMatchObject({
      disposition: 'preflight-refused',
    });
  });
});
