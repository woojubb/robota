import { describe, expect, it } from 'vitest';

import { ConversationAgent } from './conversation-agent';
import { AbstractAIProvider } from '../abstracts/abstract-ai-provider';
import { readProviderCallObservation } from '../services/provider-call-observation';
import { ManagedRunUnavailableError } from '../interfaces/managed-provider';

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

/** Answers when told to, so a test decides when a call settles. */
class GatedProvider extends AbstractAIProvider {
  readonly name: string;
  readonly version = '1.0.0';
  readonly calls: string[] = [];
  private readonly gates: Array<() => void> = [];

  constructor(
    name: string,
    private readonly gated = false,
  ) {
    super();
    this.name = name;
  }

  async chat(messages: TUniversalMessage[], _options?: IChatOptions): Promise<TUniversalMessage> {
    this.calls.push(String(messages.at(-1)?.content));
    if (this.gated) await new Promise<void>((resolve) => this.gates.push(resolve));
    return reply(`${this.name} answered`, {
      usageProvenance: 'complete',
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
      model: 'gpt-4o-mini',
    });
  }

  release(): void {
    for (const open of this.gates.splice(0)) open();
  }
}

function agentOn(provider: GatedProvider): ConversationAgent {
  return new ConversationAgent({
    name: 'side-call-agent',
    aiProviders: [provider],
    defaultModel: { provider: provider.name, model: 'gpt-4o' },
    logging: { enabled: false },
  } as never);
}

const user = (content: string): TUniversalMessage => ({
  id: `user-${content}`,
  role: 'user',
  content,
  state: 'complete',
  timestamp: new Date(),
});

describe('ConversationAgent.sideCall', () => {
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

  it('refuses a managed provider with the managed-run error and observes nothing', async () => {
    const agent = agentOn(new GatedProvider('own'));
    const events: string[] = [];
    const managed = {
      kind: 'managed-run',
      name: 'native',
      version: '1',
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
    ).rejects.toBeInstanceOf(ManagedRunUnavailableError);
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
    const provider = new GatedProvider('own', true);
    const agent = agentOn(provider);
    const delivered: string[] = [];
    const side = agent.sideCall('session-title', {
      messages: [user('title please')],
      options: { model: 'gpt-4o' },
      onExecutionEvent: (event) => delivered.push(event),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(provider.calls).toEqual(['title please']);

    const run = agent.run('next turn');
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The turn has not reached the provider: it waits for the side call's cost to settle.
    expect(provider.calls).toEqual(['title please']);
    expect(delivered).toEqual([]);

    provider.release();
    await side;
    expect(delivered).toEqual(['provider_call_completed']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(provider.calls).toEqual(['title please', expect.stringContaining('next turn')]);
    provider.release();
    await run;
  });

  it('stops waiting for a pending side call when the run is cancelled', async () => {
    const provider = new GatedProvider('own', true);
    const agent = agentOn(provider);
    void agent
      .sideCall('session-title', { messages: [user('x')], options: { model: 'gpt-4o' } })
      .catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const controller = new AbortController();
    const run = agent.run('next turn', { signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    provider.release();
  });

  it('rejects a purpose the observation could not carry', async () => {
    const agent = agentOn(new GatedProvider('own'));
    await expect(agent.sideCall('', { messages: [user('x')], options: {} })).rejects.toThrow(
      /purpose/,
    );
  });
});
