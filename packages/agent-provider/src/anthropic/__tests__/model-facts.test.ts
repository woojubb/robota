import { describe, expect, it, vi } from 'vitest';

import { AnthropicProvider } from '../provider';

import type Anthropic from '@anthropic-ai/sdk';
import type { IExecutor, TUniversalMessage } from '@robota-sdk/agent-core';

const VENDOR = 'https://api.anthropic.com';
const MESSAGES: TUniversalMessage[] = [
  { id: 'm1', role: 'user', content: 'Hi', state: 'complete', timestamp: new Date() },
];

function injected(baseURL?: string): { client: Anthropic; create: ReturnType<typeof vi.fn> } {
  const create = vi.fn().mockImplementation(async () => ({
    async *[Symbol.asyncIterator]() {
      yield { type: 'message_start', message: { usage: { input_tokens: 1, output_tokens: 0 } } };
      yield {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 1 },
      };
    },
  }));
  const client = { ...(baseURL !== undefined && { baseURL }), messages: { create } };
  return { client: client as unknown as Anthropic, create };
}

describe('Anthropic model facts', () => {
  it('answers limits and price on the vendor origin, for a row and for a snapshot', () => {
    const provider = new AnthropicProvider({ client: injected(VENDOR).client });
    expect(provider.modelLimits('claude-haiku-4-5')).toEqual({
      contextWindow: 200_000,
      maxOutput: 64_000,
    });
    expect(provider.modelPrice('claude-sonnet-4-6')).toMatchObject({ inputPerMillion: 3 });
    expect(provider.modelLimits('claude-haiku-4-5-20251001')).toEqual(
      provider.modelLimits('claude-haiku-4-5'),
    );
    expect(provider.modelPrice('claude-haiku-4-5-20251001')).toEqual(
      provider.modelPrice('claude-haiku-4-5'),
    );
  });

  it('accepts a trailing slash on the vendor origin', () => {
    expect(
      new AnthropicProvider({ client: injected(`${VENDOR}/`).client }).modelPrice('claude-opus-5'),
    ).toBeDefined();
  });

  it('answers limits but no price behind a gateway', () => {
    const provider = new AnthropicProvider({ apiKey: 'k', baseURL: 'https://gateway.example' });
    expect(provider.modelLimits('claude-sonnet-4-6')?.maxOutput).toBe(128_000);
    expect(provider.modelPrice('claude-sonnet-4-6')).toBeUndefined();
  });

  it('reports a non-vendor endpoint for an executor and for a client with no readable base URL', () => {
    const executor = { execute: vi.fn(), executeStream: vi.fn() } as unknown as IExecutor;
    expect(new AnthropicProvider({ executor }).endpointIsVendorDefault()).toBe(false);
    expect(new AnthropicProvider({ client: injected().client }).endpointIsVendorDefault()).toBe(
      false,
    );
    expect(
      new AnthropicProvider({ client: injected(VENDOR).client }).endpointIsVendorDefault(),
    ).toBe(true);
  });

  it('lets a stated entry win per member', () => {
    const provider = new AnthropicProvider({
      client: injected(VENDOR).client,
      models: {
        'claude-sonnet-4-6': {
          maxOutput: 1_000,
          price: { inputPerMillion: 1, outputPerMillion: 2 },
        },
      },
    });
    expect(provider.modelLimits('claude-sonnet-4-6')).toEqual({
      contextWindow: 1_000_000,
      maxOutput: 1_000,
    });
    expect(provider.modelPrice('claude-sonnet-4-6')).toEqual({
      inputPerMillion: 1,
      outputPerMillion: 2,
    });
  });

  it('refuses an unlisted model with no maxTokens before any request, and accepts it once stated', async () => {
    const refused = injected(VENDOR);
    await expect(
      new AnthropicProvider({ client: refused.client }).chat(MESSAGES, {
        model: 'claude-future-9',
      }),
    ).rejects.toThrow(/claude-future-9.*maxTokens.*options\.models/);
    expect(refused.create).not.toHaveBeenCalled();

    const stated = injected(VENDOR);
    await new AnthropicProvider({
      client: stated.client,
      models: { 'claude-future-9': { maxOutput: 4_096 } },
    }).chat(MESSAGES, { model: 'claude-future-9' });
    expect(stated.create.mock.calls[0]?.[0]).toMatchObject({ max_tokens: 4_096 });
  });

  it('sends the request maxTokens for an unlisted model without stating anything', async () => {
    const { client, create } = injected(VENDOR);
    await new AnthropicProvider({ client }).chat(MESSAGES, {
      model: 'claude-future-9',
      maxTokens: 500,
    });
    expect(create.mock.calls[0]?.[0]).toMatchObject({ max_tokens: 500 });
  });
});
