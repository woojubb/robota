/**
 * What an adapter states through `onSettlement` is the only source of a call's usage, cost and
 * request ID: how core reads it, orders a late charge against the journal and the observation, and
 * how it crosses an executor.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { AbstractAIProvider } from '../../abstracts/abstract-ai-provider';
import { executeChatViaExecutor } from '../../abstracts/ai-provider-helpers';
import { ConversationAgent } from '../../core/conversation-agent';
import { LocalExecutor } from '../../executors/local-executor';
import { PROVIDER_CALL_EVENTS } from '../../event-service/span-events';
import { callProvider } from '../provider-call';
import { readProviderCallObservation } from '../provider-call-observation';

import type { IAgentConfig } from '../../interfaces/agent';
import type { TExecutionJournalRecord } from '../../interfaces/execution-journal';
import type { TUniversalMessage } from '../../interfaces/messages';
import type { IChatOptions } from '../../interfaces/provider';
import type {
  IProviderCallStatement,
  TProviderCallCost,
} from '../../interfaces/provider-settlement';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

const assistant = (content: string, extra: Partial<TUniversalMessage> = {}): TUniversalMessage =>
  ({
    id: `reply-${content}`,
    role: 'assistant',
    content,
    state: 'complete',
    timestamp: new Date(),
    ...extra,
  }) as TUniversalMessage;

/** Answers with `reply` and states what `statement` builds, however the test wants to reply. */
class StatingProvider extends AbstractAIProvider {
  readonly name = 'stating';
  readonly version = '1.0.0';
  chats = 0;

  constructor(
    private readonly answer: (options: IChatOptions) => TUniversalMessage,
    readonly textResponseCacheScope?: () => string,
  ) {
    super();
  }

  async chat(_messages: TUniversalMessage[], options?: IChatOptions): Promise<TUniversalMessage> {
    this.chats += 1;
    return this.answer(options ?? {});
  }
}

const agents: ConversationAgent[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(agents.splice(0).map((agent) => agent.destroy()));
});

function agentOn(provider: StatingProvider, cache = false): ConversationAgent {
  const agent = new ConversationAgent({
    name: 'settlement-agent',
    aiProviders: [provider],
    defaultModel: { provider: provider.name, model: 'm' },
    tools: [],
    logging: { level: 'silent', enabled: false },
    ...(cache ? { cache: { enabled: true, maxEntries: 10, ttlMs: 60_000 } } : {}),
  } as IAgentConfig);
  agents.push(agent);
  return agent;
}

/**
 * A whole run on an agent of its own. It takes every step a run takes and more, so a run that was
 * under way before it and has not gone on by its end is being held.
 */
async function anotherRunEnds(): Promise<void> {
  await agentOn(new StatingProvider(() => assistant('elsewhere'))).run('elsewhere');
}

const counts = { promptTokens: 10, completionTokens: 5, totalTokens: 15 };
const unknownRate: TProviderCallCost = { status: 'unknown', reason: 'no-rate' };

function observationsOf(events: Array<[string, Record<string, unknown>]>) {
  return events
    .filter(([event]) => event === PROVIDER_CALL_EVENTS.COMPLETED)
    .map(([, data]) => readProviderCallObservation(data));
}

describe('what an adapter states is the call', () => {
  it('reads a reply that only decorates itself as no usage and an unreported cost', async () => {
    const decorated = assistant('answer', {
      usage: counts,
      metadata: {
        inputTokens: 10,
        outputTokens: 5,
        promptTokens: 10,
        totalTokens: 15,
        usageProvenance: 'complete',
        providerRequestId: 'req-decorated',
      },
    } as Partial<TUniversalMessage>);
    const agent = agentOn(new StatingProvider(() => decorated));
    const events: Array<[string, Record<string, unknown>]> = [];

    await agent.run('hi', { onExecutionEvent: (event, data) => events.push([event, data]) });

    expect(observationsOf(events)).toMatchObject([
      {
        disposition: 'invoked',
        usage: { provenance: 'absent' },
        cost: { status: 'unknown', reason: 'not-reported' },
      },
    ]);
    expect(observationsOf(events)[0]).not.toHaveProperty('requestId');
    const committed = agent.getHistory().at(-1)!;
    expect(committed.metadata).toMatchObject({ usageProvenance: 'absent' });
    expect(committed.metadata).not.toHaveProperty('inputTokens');
    expect(committed.metadata).not.toHaveProperty('promptTokens');
    expect(committed.metadata).not.toHaveProperty('providerRequestId');
    // The adapter's own object is left as it was.
    expect(decorated.metadata).toHaveProperty('inputTokens', 10);
  });

  it('keeps the statement when the adapter returns a copy of the reply it stated for', async () => {
    const provider = new StatingProvider((options) => {
      options.onSettlement?.({ usage: counts, cost: unknownRate, requestId: 'req-copy' });
      return structuredClone(assistant('answer'));
    });
    const agent = agentOn(provider);
    const events: Array<[string, Record<string, unknown>]> = [];

    await agent.run('hi', { onExecutionEvent: (event, data) => events.push([event, data]) });

    expect(observationsOf(events)).toMatchObject([
      { usage: { provenance: 'complete', ...counts }, cost: unknownRate, requestId: 'req-copy' },
    ]);
    expect(agent.getHistory().at(-1)?.metadata).toMatchObject({
      inputTokens: 10,
      outputTokens: 5,
      usageProvenance: 'complete',
    });
  });

  it('lets the last statement of one request stand', async () => {
    const provider = new StatingProvider((options) => {
      options.onSettlement?.({ usage: counts, cost: unknownRate, requestId: 'first' });
      options.onSettlement?.({
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
        cost: { status: 'billed', amountMicroUsd: 7 },
        requestId: 'last',
      });
      return assistant('answer');
    });
    const agent = agentOn(provider);
    const events: Array<[string, Record<string, unknown>]> = [];

    await agent.run('hi', { onExecutionEvent: (event, data) => events.push([event, data]) });

    expect(observationsOf(events)).toMatchObject([
      {
        usage: { provenance: 'complete', totalTokens: 2 },
        cost: { status: 'billed', amountMicroUsd: 7 },
        requestId: 'last',
      },
    ]);
  });

  it('is partial when a total disagrees with its parts or the endpoint flagged the counts', async () => {
    for (const usage of [
      { ...counts, totalTokens: 99 },
      { ...counts, incomplete: true as const },
    ]) {
      const agent = agentOn(
        new StatingProvider((options) => {
          options.onSettlement?.({ usage, cost: unknownRate });
          return assistant('answer');
        }),
      );
      const events: Array<[string, Record<string, unknown>]> = [];
      await agent.run('hi', { onExecutionEvent: (event, data) => events.push([event, data]) });

      expect(observationsOf(events)[0]).toMatchObject({ usage: { provenance: 'partial' } });
      expect(agent.getHistory().at(-1)?.metadata).toMatchObject({ usageProvenance: 'partial' });
    }
  });

  it('caches a text reply and repeats no usage on a hit', async () => {
    const provider = new StatingProvider(
      (options) => {
        options.onSettlement?.({ usage: counts, cost: { status: 'billed', amountMicroUsd: 9 } });
        return assistant('same answer');
      },
      () => 'scope',
    );
    const agent = agentOn(provider, true);
    const events: Array<[string, Record<string, unknown>]> = [];
    const onExecutionEvent = (event: string, data: Record<string, unknown>) =>
      events.push([event, data]);

    await agent.ensureReady();
    agent.clearHistory();
    await agent.run('question', { onExecutionEvent });
    agent.clearHistory();
    await agent.run('question', { onExecutionEvent });

    expect(provider.chats).toBe(1);
    const [first, second] = observationsOf(events);
    expect(first).toMatchObject({ disposition: 'invoked', usage: { provenance: 'complete' } });
    expect(second).toMatchObject({ disposition: 'cache-hit' });
    expect(second).not.toHaveProperty('usage');
    expect(second).not.toHaveProperty('cost');
  });
});

describe('a charge that is still on its way', () => {
  it('lets chat resolve first, then records the charge, observes, and only then ends the run', async () => {
    const charge = deferred<TProviderCallCost>();
    const provider = new StatingProvider((options) => {
      options.onSettlement?.({
        usage: counts,
        cost: { pending: charge.promise, withinMs: 60_000 },
      });
      return assistant('answer');
    });
    const agent = agentOn(provider);
    const order: string[] = [];
    const records: TExecutionJournalRecord[] = [];
    const committed = deferred<void>();

    const run = agent
      .run('hi', {
        executionJournal: {
          append: async (record) => {
            records.push(record);
            order.push(record.kind);
          },
        },
        onExecutionEvent: (event) => {
          if (event === PROVIDER_CALL_EVENTS.COMPLETED) order.push('observation');
          if (event === 'assistant_message_committed') committed.resolve();
        },
      })
      .then(() => order.push('run ended'));

    // The reply is committed and journaled; nothing waits on the charge until the run would end.
    await committed.promise;
    expect(agent.getHistory().at(-1)?.content).toBe('answer');
    await anotherRunEnds();

    order.push('charge arrives');
    charge.resolve({ status: 'billed', amountMicroUsd: 42 });
    await run;

    expect(order).toEqual([
      'model-request',
      'model-response',
      'charge arrives',
      'model-charge',
      'observation',
      'run ended',
    ]);
    expect(records.find((record) => record.kind === 'model-charge')).toMatchObject({
      cost: { status: 'billed', amountMicroUsd: 42 },
    });
    // The response record carries the committed usage and no cost.
    const response = records.find((record) => record.kind === 'model-response');
    expect(response?.kind === 'model-response' && response.response.metadata).toMatchObject({
      usageProvenance: 'complete',
    });
  });

  it('writes an immediate charge before the observation, for a call that stated one outright', async () => {
    const provider = new StatingProvider((options) => {
      options.onSettlement?.({ usage: counts, cost: { status: 'billed', amountMicroUsd: 3 } });
      return assistant('answer');
    });
    const agent = agentOn(provider);
    const order: string[] = [];

    await agent.run('hi', {
      executionJournal: { append: async (record) => void order.push(record.kind) },
      onExecutionEvent: (event) => {
        if (event === PROVIDER_CALL_EVENTS.COMPLETED) order.push('observation');
      },
    });

    expect(order).toEqual(['model-request', 'model-response', 'model-charge', 'observation']);
  });

  it('makes a charge that misses its bound unknown, without holding the run past it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const never = new Promise<TProviderCallCost>(() => {});
    const provider = new StatingProvider((options) => {
      options.onSettlement?.({ usage: counts, cost: { pending: never, withinMs: 20 } });
      return assistant('answer');
    });
    const agent = agentOn(provider);
    const events: Array<[string, Record<string, unknown>]> = [];
    const committed = deferred<void>();
    let ended = false;

    const run = agent
      .run('hi', {
        onExecutionEvent: (event, data) => {
          events.push([event, data]);
          if (event === 'assistant_message_committed') committed.resolve();
        },
      })
      .then(() => {
        ended = true;
      });
    // The reply is committed after the wait for its charge has begun.
    await committed.promise;
    await vi.advanceTimersByTimeAsync(19);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await run;

    expect(observationsOf(events)).toMatchObject([
      { outcome: 'success', cost: { status: 'unknown', reason: 'charge-unavailable' } },
    ]);
  });

  it.each([Infinity, 2 ** 31])('waits for a charge whose bound is %d', async (withinMs) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const charge = deferred<TProviderCallCost>();
    const observed: unknown[] = [];

    const result = await callProvider(
      {
        source: { kind: 'side', purpose: 'test' },
        route: () => ({ providerId: 'p', modelId: 'm' }),
        emit: (event, data) => {
          if (event === PROVIDER_CALL_EVENTS.COMPLETED)
            observed.push(readProviderCallObservation(data));
        },
      },
      (call) =>
        call.invoke(
          async (_messages, options) => {
            options.onSettlement?.({ usage: counts, cost: { pending: charge.promise, withinMs } });
            return assistant('answer');
          },
          [],
          { model: 'm' },
        ),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(observed).toEqual([]);

    charge.resolve({ status: 'billed', amountMicroUsd: 7 });
    await result.settled;
    expect(observed).toMatchObject([{ cost: { status: 'billed', amountMicroUsd: 7 } }]);
  });

  it('makes a malformed or failed charge unknown too', async () => {
    for (const pending of [
      Promise.resolve({ status: 'billed', amountMicroUsd: -1 } as TProviderCallCost),
      Promise.reject(new Error('lookup failed')),
    ]) {
      const agent = agentOn(
        new StatingProvider((options) => {
          options.onSettlement?.({ usage: counts, cost: { pending, withinMs: 1_000 } });
          return assistant('answer');
        }),
      );
      const events: Array<[string, Record<string, unknown>]> = [];
      await agent.run('hi', { onExecutionEvent: (event, data) => events.push([event, data]) });
      expect(observationsOf(events)).toMatchObject([
        { cost: { status: 'unknown', reason: 'charge-unavailable' } },
      ]);
    }
  });

  it('makes the charge of a cancelled run unknown at once', async () => {
    const never = new Promise<TProviderCallCost>(() => {});
    const controller = new AbortController();
    const observed: unknown[] = [];

    const result = await callProvider(
      {
        source: { kind: 'side', purpose: 'test' },
        signal: controller.signal,
        route: () => ({ providerId: 'p', modelId: 'm' }),
        emit: (event, data) => {
          if (event === PROVIDER_CALL_EVENTS.COMPLETED)
            observed.push(readProviderCallObservation(data));
        },
      },
      (call) =>
        call.invoke(
          async (_messages, options) => {
            options.onSettlement?.({ usage: counts, cost: { pending: never, withinMs: 60_000 } });
            return assistant('answer');
          },
          [],
          { model: 'm' },
        ),
    );

    expect(observed).toEqual([]);
    controller.abort();
    await result.settled;
    expect(observed).toMatchObject([{ cost: { status: 'unknown', reason: 'charge-unavailable' } }]);
  });

  it('makes the next run wait for the charge of a side call', async () => {
    const charge = deferred<TProviderCallCost>();
    const order: string[] = [];
    const provider = new StatingProvider((options) => {
      order.push('provider asked');
      options.onSettlement?.({
        usage: counts,
        cost: { pending: charge.promise, withinMs: 60_000 },
      });
      return assistant('answer');
    });
    const agent = agentOn(provider);
    const events: Array<[string, Record<string, unknown>]> = [];

    await agent.sideCall('title', {
      messages: [
        { id: 'u', role: 'user', content: 'name', state: 'complete', timestamp: new Date() },
      ],
      options: { model: 'm' },
      onExecutionEvent: (event, data) => {
        events.push([event, data]);
        order.push('observation');
      },
    });

    const next = agent.run('hi');
    await anotherRunEnds();
    order.push('charge arrives');
    charge.resolve({ status: 'billed', amountMicroUsd: 11 });
    await next;

    expect(order).toEqual(['provider asked', 'charge arrives', 'observation', 'provider asked']);

    expect(observationsOf(events)).toMatchObject([
      {
        source: { kind: 'side', purpose: 'title' },
        cost: { status: 'billed', amountMicroUsd: 11 },
      },
    ]);
  });
});

const user: TUniversalMessage = {
  id: 'u',
  role: 'user',
  content: 'hi',
  state: 'complete',
  timestamp: new Date(),
};

describe('the executor envelope', () => {
  const statement = (requestId: string): IProviderCallStatement => ({
    usage: counts,
    cost: unknownRate,
    requestId,
  });

  it('reaches the caller once, from the attempt that answered, after a retry', async () => {
    const executor = new LocalExecutor({ maxRetries: 1, retryDelay: 1 });
    let attempts = 0;
    executor.registerProvider('p', {
      chat: async (_messages, options) => {
        attempts += 1;
        options?.onSettlement?.(statement(`attempt-${attempts}`));
        if (attempts === 1) throw new Error('transient');
        return assistant('answer');
      },
    });
    const caller = vi.fn();

    const result = await executeChatViaExecutor(executor, 'p', [user], {
      model: 'm',
      onSettlement: caller,
    });

    expect(attempts).toBe(2);
    expect(result.settlement).toEqual(statement('attempt-2'));
    expect(caller).toHaveBeenCalledTimes(1);
    expect(caller).toHaveBeenCalledWith(statement('attempt-2'));
  });

  it('puts the statement on the stream terminal and publishes it once', async () => {
    const executor = new LocalExecutor();
    executor.registerProvider('p', {
      chatStream: async function* (_messages, options) {
        yield assistant('part');
        options?.onSettlement?.(statement('streamed'));
      },
    });
    const caller = vi.fn();
    const { executeChatStreamViaExecutor } = await import('../../abstracts/ai-provider-helpers');

    const events = [];
    for await (const event of executeChatStreamViaExecutor(executor, 'p', [user], {
      model: 'm',
      onSettlement: caller,
    })) {
      events.push(event);
    }

    expect(events.at(-1)).toEqual({ kind: 'terminal', settlement: statement('streamed') });
    expect(caller).toHaveBeenCalledTimes(1);
  });

  it('is not published by an executor that stated nothing', async () => {
    const executor = new LocalExecutor();
    executor.registerProvider('p', { chat: async () => assistant('answer') });
    const caller = vi.fn();

    const result = await executeChatViaExecutor(executor, 'p', [user], {
      model: 'm',
      onSettlement: caller,
    });

    expect(result).not.toHaveProperty('settlement');
    expect(caller).not.toHaveBeenCalled();
  });
});

describe('a journaled reply is charged however its call ended', () => {
  const billed: TProviderCallCost = { status: 'billed', amountMicroUsd: 77 };

  /** A provider that says when it is asked and answers with a stated cost once the test lets it. */
  function gatedProvider(gate: Promise<void>, cost: IProviderCallStatement['cost'] = billed) {
    const asked = deferred<IChatOptions>();
    const provider = new (class extends StatingProvider {
      override async chat(messages: TUniversalMessage[], options?: IChatOptions) {
        asked.resolve(options ?? {});
        await gate;
        return super.chat(messages, options);
      }
    })((options) => {
      options.onSettlement?.({ usage: counts, cost });
      return assistant('late');
    });
    return { provider, asked: asked.promise };
  }

  function recording() {
    const records: TExecutionJournalRecord[] = [];
    const events: Array<[string, Record<string, unknown>]> = [];
    return {
      records,
      events,
      journal: { append: async (record: TExecutionJournalRecord) => void records.push(record) },
      onExecutionEvent: (event: string, data: Record<string, unknown>) =>
        events.push([event, data]),
    };
  }

  it('writes the stated charge when the run is cancelled while the provider is working', async () => {
    const gate = deferred<void>();
    const { provider, asked } = gatedProvider(gate.promise);
    const agent = agentOn(provider);
    const seen = recording();
    const controller = new AbortController();
    const run = agent.run('hi', {
      signal: controller.signal,
      executionJournal: seen.journal,
      onExecutionEvent: seen.onExecutionEvent,
    });
    run.catch(() => {});
    await asked;
    controller.abort();
    gate.resolve();
    // A cancelled run ends with its history, not with a throw.
    await run;

    expect(seen.records.map((record) => record.kind)).toEqual([
      'model-request',
      'model-response',
      'model-charge',
    ]);
    expect(seen.records.at(-1)).toMatchObject({ cost: billed });
    expect(observationsOf(seen.events)).toMatchObject([{ outcome: 'interrupted', cost: billed }]);
  });

  it('writes the stated charge when the idle timeout fires while the provider is working', async () => {
    const gate = deferred<void>();
    const { provider, asked } = gatedProvider(gate.promise);
    const agent = new ConversationAgent({
      name: 'idle-agent',
      aiProviders: [provider],
      defaultModel: { provider: provider.name, model: 'm' },
      timeout: 20,
      tools: [],
      logging: { level: 'silent', enabled: false },
    } as IAgentConfig);
    agents.push(agent);
    const seen = recording();
    const run = agent.run('hi', {
      executionJournal: seen.journal,
      onExecutionEvent: seen.onExecutionEvent,
    });
    run.catch(() => {});
    const { signal } = await asked;
    signal?.addEventListener('abort', () => gate.resolve(), { once: true });
    await expect(run).rejects.toThrow(/idle timeout/);

    expect(seen.records.map((record) => record.kind)).toEqual([
      'model-request',
      'model-response',
      'model-charge',
    ]);
    expect(seen.records.at(-1)).toMatchObject({ cost: billed });
    expect(observationsOf(seen.events)).toMatchObject([{ outcome: 'failure', cost: billed }]);
  });

  it('states an unavailable charge for a pending cost that cannot be awaited', async () => {
    const gate = deferred<void>();
    const pending = new Promise<TProviderCallCost>(() => {});
    const { provider, asked } = gatedProvider(gate.promise, { pending, withinMs: 60_000 });
    const agent = agentOn(provider);
    const seen = recording();
    const controller = new AbortController();
    const run = agent.run('hi', {
      signal: controller.signal,
      executionJournal: seen.journal,
      onExecutionEvent: seen.onExecutionEvent,
    });
    run.catch(() => {});
    await asked;
    controller.abort();
    gate.resolve();
    await run;
    expect(seen.records.at(-1)).toMatchObject({
      kind: 'model-charge',
      cost: { status: 'unknown', reason: 'charge-unavailable' },
    });
  });

  it('writes no charge for a call that failed before any reply was journaled', async () => {
    const provider = new StatingProvider(() => {
      throw new Error('provider down');
    });
    const agent = agentOn(provider);
    const seen = recording();
    await expect(
      agent.run('hi', { executionJournal: seen.journal, onExecutionEvent: seen.onExecutionEvent }),
    ).rejects.toThrow('provider down');
    expect(seen.records.map((record) => record.kind)).toEqual(['model-request', 'model-failure']);
    expect(observationsOf(seen.events)).toMatchObject([
      { outcome: 'failure', cost: { status: 'unknown', reason: 'not-reported' } },
    ]);
  });
});
