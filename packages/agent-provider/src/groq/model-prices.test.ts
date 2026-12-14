import { createUserMessage, estimateCallCost } from '@robota-sdk/agent-core';
import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';

import { GROQ_LIST_PRICE_MODEL, GROQ_MODEL_LIMITS, GROQ_MODEL_PRICES } from './model-prices';
import { GroqProvider } from './provider';

import type { IProviderCallStatement } from '@robota-sdk/agent-core';

const baseURL = 'https://api.groq.com/openai/v1';
const row = GROQ_MODEL_PRICES.models[GROQ_LIST_PRICE_MODEL];

function providerAnswering(usage: object): GroqProvider {
  const fetch: typeof globalThis.fetch = async (url) => {
    const response = Response.json({
      id: 'chatcmpl_synthetic',
      object: 'chat.completion',
      created: 0,
      model: GROQ_LIST_PRICE_MODEL,
      choices: [
        { index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' },
      ],
      usage,
    });
    Object.defineProperty(response, 'url', { value: String(url) });
    return response;
  };
  return new GroqProvider({
    client: new OpenAI({ apiKey: 'synthetic', baseURL, fetch, maxRetries: 0 }),
    defaultModel: GROQ_LIST_PRICE_MODEL,
  });
}

describe('Groq model prices', () => {
  it.each([
    ['price', GROQ_MODEL_PRICES],
    ['limits', GROQ_MODEL_LIMITS],
  ])('every %s row has a source URL and a date', (_name, table) => {
    expect(table.sourceUrl).toBe('https://console.groq.com/docs/model/openai/gpt-oss-20b');
    expect(table.verifiedAt).toBe('2026-12-14');
    expect(Object.keys(table.models)).toEqual([GROQ_LIST_PRICE_MODEL]);
  });

  it('states the verified rates and limits', () => {
    expect(row).toEqual({
      inputPerMillion: 0.17,
      cacheReadPerMillion: 0.09,
      outputPerMillion: 0.36,
    });
    expect(GROQ_MODEL_LIMITS.models[GROQ_LIST_PRICE_MODEL]).toEqual({
      contextWindow: 131_072,
      maxOutput: 65_536,
    });
  });

  it.each([
    [1_000, 420, 600],
    [1_000, 420, 0],
    [7, 3, 7],
    [123_457, 9_001, 100_003],
    [0, 5, 0],
  ])(
    'prices %d prompt, %d completion, %d cached as core estimates the row',
    async (prompt, completion, cached) => {
      const provider = providerAnswering({
        prompt_tokens: prompt,
        completion_tokens: completion,
        total_tokens: prompt + completion,
        prompt_tokens_details: { cached_tokens: cached },
      });
      const states: IProviderCallStatement[] = [];
      await provider.chat([createUserMessage('Hello')], {
        onSettlement: (statement) => states.push(statement),
      });
      const cost = states[0]?.cost;

      const core = estimateCallCost(row, {
        provenance: 'complete',
        promptTokens: prompt,
        completionTokens: completion,
        totalTokens: prompt + completion,
        cacheReadTokens: cached,
      });
      expect(core.status).toBe('estimated');
      expect(cost).toEqual(core);

      const formula = (prompt - cached) * 0.17 + cached * 0.09 + completion * 0.36;
      expect(Math.abs((cost as { amountMicroUsd: number }).amountMicroUsd - formula)).toBeLessThan(
        1,
      );
    },
  );

  it("serves the price only while the provider is on Groq's endpoint", () => {
    const own = providerAnswering({});
    expect(own.modelPrice(GROQ_LIST_PRICE_MODEL)).toEqual(row);
    expect(own.modelLimits(GROQ_LIST_PRICE_MODEL)).toEqual({
      contextWindow: 131_072,
      maxOutput: 65_536,
    });
    expect(own.modelPrice('other/model')).toBeUndefined();

    const elsewhere = new GroqProvider({
      client: new OpenAI({
        apiKey: 'synthetic',
        baseURL: 'https://proxy.example/v1',
        maxRetries: 0,
      }),
    });
    expect(elsewhere.modelPrice(GROQ_LIST_PRICE_MODEL)).toBeUndefined();
    expect(elsewhere.modelLimits(GROQ_LIST_PRICE_MODEL)).toBeUndefined();
  });
});
