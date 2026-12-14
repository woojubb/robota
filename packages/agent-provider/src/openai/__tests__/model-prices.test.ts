import { describe, expect, it, vi } from 'vitest';

import { estimateCallCost, readCallUsage } from '@robota-sdk/agent-core';

import { OPENAI_TABLES } from '../models.js';

import type { IChatOptions, IModelPrice } from '@robota-sdk/agent-core';

const TABLE = OPENAI_TABLES.price?.models ?? {};

const lookup = (id: string): IModelPrice | undefined =>
  Object.hasOwn(TABLE, id) ? TABLE[id] : undefined;

describe('OpenAI model prices', () => {
  it.each([
    ['gpt-5.1', 1.25, 10],
    ['gpt-4.1', 2, 8],
    ['gpt-4.1-mini', 0.4, 1.6],
    ['gpt-4o', 2.5, 10],
    ['gpt-4o-mini', 0.15, 0.6],
    ['o3', 2, 8],
  ])('prices %s at %d / %d per million', (model, input, output) => {
    expect(lookup(model)).toMatchObject({
      inputPerMillion: input,
      outputPerMillion: output,
    });
  });

  it.each([
    ['gpt-5.1', 0.125],
    ['gpt-4.1', 0.5],
    ['gpt-4.1-mini', 0.1],
    ['gpt-4o', 1.25],
    ['gpt-4o-mini', 0.075],
    ['o3', 0.5],
  ])('declares %s cached-input rate %d and no cache write rate', (model, read) => {
    const price = lookup(model);
    expect(price).toMatchObject({ cacheReadPerMillion: read });
    expect(price).not.toHaveProperty('cacheWritePerMillion');
  });

  it('prices a cached call at the cached-input rate', () => {
    expect(
      estimateCallCost(
        lookup('gpt-4o'),
        readCallUsage({
          promptTokens: 1_000,
          completionTokens: 100,
          totalTokens: 1_100,
          cacheReadTokens: 600,
        }),
      ),
    ).toEqual({ status: 'estimated', amountMicroUsd: 2750 });
  });

  it.each([
    {
      reported: 'gpt-4o-2024-08-06',
      requested: 'gpt-4o-mini',
      model: 'gpt-4o-2024-08-06',
      micro: 2750,
    },
    {
      reported: 'gpt-4o-mini-2024-07-18',
      requested: 'gpt-4o',
      model: 'gpt-4o-mini-2024-07-18',
      micro: 165,
    },
    { reported: undefined, requested: 'gpt-4o', model: 'gpt-4o', micro: 2750 },
    {
      reported: 'gpt-4o-2099-01-01',
      requested: 'gpt-4o',
      model: 'gpt-4o-2099-01-01',
      micro: undefined,
    },
  ])(
    'uses model $model to price a Chat Completions reply',
    async ({ reported, requested, model, micro }) => {
      vi.resetModules();
      const { default: OpenAI } = await import('openai');
      const { OpenAIProvider } = await import('../provider.js');
      const core = await import('@robota-sdk/agent-core');
      const client = new OpenAI({
        apiKey: 'test-key',
        maxRetries: 0,
        fetch: async () =>
          Response.json({
            model: reported,
            choices: [
              { message: { role: 'assistant', content: 'generated title' }, finish_reason: 'stop' },
            ],
            usage: {
              prompt_tokens: 1000,
              completion_tokens: 100,
              total_tokens: 1100,
              prompt_tokens_details: { cached_tokens: 600 },
            },
          }),
      });
      const provider = new OpenAIProvider({
        client,
        apiSurface: 'chat-completions',
        defaultModel: requested,
      });
      const states: Parameters<NonNullable<IChatOptions['onSettlement']>>[0][] = [];
      const response = await provider.chat([core.createUserMessage('Make a title')], {
        onSettlement: (statement) => states.push(statement),
      });
      expect(response.metadata?.['model']).toBe(model);
      expect(states).toHaveLength(1);
      expect(states[0]?.usage).toEqual({
        promptTokens: 1000,
        completionTokens: 100,
        totalTokens: 1100,
        cacheReadTokens: 600,
      });
      // The cost is whole micro-USD from the table row: 400 uncached and 600 cached prompt tokens
      // plus 100 completion tokens, each at its per-million rate, and a unit of USD per million tokens
      // is one micro-USD per token.
      expect(states[0]?.cost).toEqual(
        micro === undefined
          ? { status: 'unknown', reason: 'no-rate' }
          : { status: 'estimated', amountMicroUsd: micro },
      );
    },
  );

  it('does not borrow a family price for an unlisted model', () => {
    for (const model of ['gpt-4-turbo', 'o1', 'o3-mini']) {
      expect(lookup(model)).toBeUndefined();
    }
  });
});
