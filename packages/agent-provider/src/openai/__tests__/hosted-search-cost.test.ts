/**
 * What a Responses call that searched costs: a hosted search is a charge of its own, counted from the
 * reply's `web_search_call` items and priced only where the vendor's list price states a per-search rate.
 */
import { createUserMessage } from '@robota-sdk/agent-core';
import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';

import { OPENAI_TABLES } from '../models';
import { OpenAIProvider } from '../provider';

import type { IProviderCallStatement } from '@robota-sdk/agent-core';

const messages = [createUserMessage('What changed?')];
const usage = { input_tokens: 1000, output_tokens: 400, total_tokens: 1400 };

function wireClient(model: string, searches: number): OpenAI {
  const output = [
    ...Array.from({ length: searches }, (_, index) => ({
      type: 'web_search_call',
      id: `ws_${index}`,
      status: 'completed',
      action: { type: 'search', query: `query ${index}` },
    })),
    {
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'answer', annotations: [] }],
    },
  ];
  const response = {
    id: 'resp-1',
    model,
    status: 'completed',
    output_text: 'answer',
    output,
    usage,
  };
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    const streaming = (JSON.parse(String(init?.body)) as { stream?: boolean }).stream === true;
    return streaming
      ? new Response(
          `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'answer' })}\n\n` +
            `data: ${JSON.stringify({ type: 'response.completed', response })}\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        )
      : Response.json(response);
  };
  return new OpenAI({
    apiKey: 'test-key',
    baseURL: 'https://api.openai.com/v1',
    fetch,
    maxRetries: 0,
  });
}

async function costs(model: string, searches: number): Promise<IProviderCallStatement['cost'][]> {
  const provider = new OpenAIProvider({
    client: wireClient(model, searches),
    apiSurface: 'responses',
    defaultModel: model,
    nativeWebTools: { webSearch: true },
  });
  const chat: IProviderCallStatement[] = [];
  await provider.chat(messages, { onSettlement: (s) => chat.push(s) });
  const stream: IProviderCallStatement[] = [];
  for await (const frame of provider.chatStream(messages, {
    onSettlement: (s) => stream.push(s),
  })) {
    expect(frame).toBeDefined();
  }
  return [...chat, ...stream].map((statement) => statement.cost);
}

describe('OpenAI Responses call that searched', () => {
  it('adds the per-search fee to the token cost where the model states a search rate', async () => {
    const rates = OPENAI_TABLES.price?.models['gpt-4o'];
    expect(rates?.unitRates).toEqual({ webSearchCall: 0.01 });
    // 1000 * 2.5 + 400 * 10 micro-USD of tokens, plus two searches at 0.01 USD.
    const expected = { status: 'estimated', amountMicroUsd: 6500 + 2 * 10_000 };
    expect(await costs('gpt-4o', 2)).toEqual([expected, expected]);
  });

  it('prices a reply that did not search without a search charge', async () => {
    const expected = { status: 'estimated', amountMicroUsd: 6500 };
    expect(await costs('gpt-4o', 0)).toEqual([expected, expected]);
  });

  it.each(['gpt-4.1-mini', 'gpt-4o-mini'])(
    'is unknown on %s, whose search content bills as tokens the usage may not include',
    async (model) => {
      expect(OPENAI_TABLES.price?.models[model]?.unitRates).toBeUndefined();
      const unknown = { status: 'unknown', reason: 'unit-unpriced' };
      expect(await costs(model, 1)).toEqual([unknown, unknown]);
      // The same model without a search is priced.
      expect(await costs(model, 0)).toMatchObject([
        { status: 'estimated' },
        { status: 'estimated' },
      ]);
    },
  );
});
