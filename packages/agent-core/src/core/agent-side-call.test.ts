import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConversationAgent } from './conversation-agent';
import { AbstractAIProvider } from '../abstracts/abstract-ai-provider';
import { readProviderCallObservation } from '../services/provider-call-observation';

import type { IChatOptions } from '../interfaces/provider';
import type { TUniversalMessage } from '../interfaces/messages';

const reply = (
  content: string,
  metadata: Record<string, string | number> = {},
): TUniversalMessage => ({
  id: `reply-${content}`,
  role: 'assistant',
  content,
  state: 'complete',
  timestamp: new Date(),
  metadata,
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

/** Says when each call arrives and answers when told to, so a test decides when a call settles. */
class GatedProvider extends AbstractAIProvider {
  readonly name: string;
  readonly version = '1.0.0';
  private readonly gates: Array<() => void> = [];
  private readonly arrivals = [deferred(), deferred()];
  private arrived = 0;

  constructor(
    name: string,
    private readonly gated = false,
    readonly calls: string[] = [],
  ) {
    super();
    this.name = name;
  }

  /** Resolves once that call, the first or the second, is in the provider. */
  reached(call: 1 | 2): Promise<void> {
    return this.arrivals[call - 1]!.promise;
  }

  async chat(messages: TUniversalMessage[], options?: IChatOptions): Promise<TUniversalMessage> {
    this.calls.push(String(messages.at(-1)?.content));
    this.arrivals[this.arrived++]?.resolve();
    if (this.gated) await new Promise<void>((resolve) => this.gates.push(resolve));
    options?.onSettlement?.({
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      cost: { status: 'unknown', reason: 'no-rate' },
    });
    return reply(`${this.name} answered`, { model: 'gpt-4o-mini' });
  }

  release(): void {
    for (const open of this.gates.splice(0)) open();
  }
}

function agentOn(provider: GatedProvider, timeout?: number): ConversationAgent {
  return new ConversationAgent({
    name: 'side-call-agent',
    aiProviders: [provider],
    defaultModel: { provider: provider.name, model: 'gpt-4o' },
    ...(timeout !== undefined && { timeout }),
    logging: { enabled: false },
  } as never);
}

/**
 * A whole run on an agent of its own. It takes every step a run takes to its provider and more, so
 * a run that was started before it and is not there by its end is being held.
 */
async function anotherRunEnds(): Promise<void> {
  await agentOn(new GatedProvider('another')).run('elsewhere');
}

const user = (content: string): TUniversalMessage => ({
  id: `user-${content}`,
  role: 'user',
  content,
  state: 'complete',
  timestamp: new Date(),
});

describe('ConversationAgent.sideCall', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('observes one call sourced by its purpose, on the provider it is given', async () => {
    const own = new GatedProvider('own');
    const other = new GatedProvider('other');
    const agent = agentOn(own);
    const events: Array<[string, Record<string, unknown>]> = [];

    const answer = await agent.sideCall('session-title', {
      provider: other,
      messages: [user('name this')],
      options: { model: 'gpt-4o-mini' },
      onExecutionEvent: (event, data) => events.push([event, data]),
    });

    expect(answer.content).toBe('other answered');
    expect(own.calls).toEqual([]);
    expect(other.calls).toEqual(['name this']);
    const completed = events.filter(([event]) => event === 'provider_call_completed');
    expect(completed).toHaveLength(1);
    const observation = readProviderCallObservation(completed[0]![1]);
    expect(observation).toMatchObject({
      kind: 'call',
      source: { kind: 'side', purpose: 'session-title' },
      disposition: 'invoked',
      outcome: 'success',
      providerId: 'other',
      modelId: 'gpt-4o-mini',
      usage: { provenance: 'complete', promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    });
  });

  it('attributes a call that names no model to the one the reply says answered', async () => {
    const own = new GatedProvider('own');
    const agent = agentOn(own);
    const events: Array<[string, Record<string, unknown>]> = [];
    await agent.sideCall('session-title', {
      messages: [user('hi')],
      options: {},
      onExecutionEvent: (event, data) => events.push([event, data]),
    });
    expect(events[0]![1]).toMatchObject({ providerId: 'own', modelId: 'gpt-4o-mini' });
  });

  it('refuses a managed provider with a capability refusal and observes nothing', async () => {
    const agent = agentOn(new GatedProvider('own'));
    const events: string[] = [];
    const managed = {
      kind: 'managed-run',
      name: 'native',
      version: '1',
      continuation: { mode: 'fresh' },
      run: async () => {
        throw new Error('not reached');
      },
      validateConfig: () => true,
    };
    await expect(
      agent.sideCall('advisor', {
        provider: managed as never,
        messages: [user('x')],
        options: {},
        onExecutionEvent: (event) => events.push(event),
      }),
    ).rejects.toMatchObject({
      code: 'EXECUTION_CAPABILITY_UNAVAILABLE',
      capability: 'modelRequests',
      use: 'a side call',
    });
    expect(events).toEqual([]);
  });

  it('observes a failed call once, without cost', async () => {
    const failing = new GatedProvider('failing');
    failing.chat = async () => {
      throw new Error('provider down');
    };
    const agent = agentOn(failing);
    const events: Array<[string, Record<string, unknown>]> = [];
    await expect(
      agent.sideCall('permission-classifier', {
        messages: [user('x')],
        options: { model: 'gpt-4o' },
        onExecutionEvent: (event, data) => events.push([event, data]),
      }),
    ).rejects.toThrow('provider down');
    expect(events).toHaveLength(1);
    expect(events[0]![1]).toMatchObject({
      outcome: 'failure',
      source: { kind: 'side', purpose: 'permission-classifier' },
      cost: { status: 'unknown' },
    });
  });

  it('joins a side call still pending before the next run is admitted', async () => {
    const order: string[] = [];
    const provider = new GatedProvider('own', true, order);
    const agent = agentOn(provider);
    const side = agent.sideCall('session-title', {
      messages: [user('title please')],
      options: { model: 'gpt-4o' },
      onExecutionEvent: (event) => order.push(event),
    });
    await provider.reached(1);

    const run = agent.run('next turn');
    await anotherRunEnds();
    order.push('side call released');
    provider.release();
    await side;
    await provider.reached(2);
    provider.release();
    await run;

    // The turn reaches the provider only after the side call's cost has settled.
    expect(order).toEqual([
      'title please',
      'side call released',
      'provider_call_completed',
      expect.stringContaining('next turn'),
    ]);
  });

  it('stops waiting for a pending side call when the run is cancelled', async () => {
    const provider = new GatedProvider('own', true);
    const agent = agentOn(provider);
    void agent
      .sideCall('session-title', { messages: [user('x')], options: { model: 'gpt-4o' } })
      .catch(() => undefined);
    await provider.reached(1);
    const controller = new AbortController();
    const run = agent.run('next turn', { signal: controller.signal });
    await anotherRunEnds();
    controller.abort();
    await expect(run).rejects.toMatchObject({
      name: 'AbortError',
      message: 'Run aborted while a side call was outstanding',
    });
    provider.release();
  });

  it('settles a side call that never answers after the configured timeout and lets the next run start', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const hung = new GatedProvider('own', true);
    const agent = agentOn(hung, 40);
    const events: Array<[string, Record<string, unknown>]> = [];
    const side = agent.sideCall('session-title', {
      messages: [user('title please')],
      options: { model: 'gpt-4o' },
      onExecutionEvent: (event, data) => events.push([event, data]),
    });
    const outcome = side.then(
      () => 'answered',
      (error: Error) => error.message,
    );

    await hung.reached(1);
    await vi.advanceTimersByTimeAsync(39);
    expect(events).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await expect(outcome).resolves.toMatch(/idle timeout/);

    expect(events).toHaveLength(1);
    expect(events[0]![1]).toMatchObject({
      source: { kind: 'side', purpose: 'session-title' },
      cost: { status: 'unknown' },
    });
    expect(['failure', 'interrupted']).toContain(events[0]![1]['outcome']);

    // The ledger is released: the next run reaches the provider instead of waiting forever.
    const run = agent.run('next turn');
    await hung.reached(2);
    hung.release();
    await expect(run).resolves.toBe('own answered');
  });

  it('rejects a purpose the observation could not carry', async () => {
    const agent = agentOn(new GatedProvider('own'));
    await expect(agent.sideCall('', { messages: [user('x')], options: {} })).rejects.toThrow(
      /purpose/,
    );
  });
});
