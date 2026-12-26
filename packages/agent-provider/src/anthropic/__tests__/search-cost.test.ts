/**
 * What an Anthropic call that searched costs: the web searches the call made are a charge of their
 * own, read from the usage the stream reports, and priced only where the model states a search rate.
 */
import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';

import { ANTHROPIC_TABLES } from '../models';
import { AnthropicProvider } from '../provider';

import type { IProviderCallStatement, TUniversalMessage } from '@robota-sdk/agent-core';

const MODEL = 'claude-sonnet-4-6';
const USER: TUniversalMessage[] = [
  { id: '1', role: 'user', content: 'test', state: 'complete', timestamp: new Date() },
];

/** One streamed answer: 1000 prompt and 200 completion tokens, with the searches the final usage states. */
function sse(searches: number | undefined): string {
  const serverToolUse =
    searches === undefined ? {} : { server_tool_use: { web_search_requests: searches } };
  const events: Array<[string, unknown]> = [
    [
      'message_start',
      {
        type: 'message_start',
        message: {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: MODEL,
          content: [],
          usage: { input_tokens: 1000, output_tokens: 1, server_tool_use: null },
        },
      },
    ],
    [
      'content_block_start',
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ],
    [
      'content_block_delta',
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello' } },
    ],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    [
      'message_delta',
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 200, ...serverToolUse },
      },
    ],
    ['message_stop', { type: 'message_stop' }],
  ];
  return events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}

function provider(
  searches: number | undefined,
  models?: ConstructorParameters<typeof AnthropicProvider>[0]['models'],
): AnthropicProvider {
  const fetch = vi.fn(
    async () =>
      new Response(sse(searches), {
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'request-id': 'req_1' },
      }),
  ) as unknown as typeof globalThis.fetch;
  const client = new Anthropic({ apiKey: 'test-key', fetch, baseURL: 'https://api.anthropic.com' });
  return new AnthropicProvider({ client, ...(models !== undefined && { models }) });
}

/** The cost of one completed call and one streamed call. */
async function costs(target: AnthropicProvider): Promise<IProviderCallStatement['cost'][]> {
  const chat: IProviderCallStatement[] = [];
  await target.chat(USER, { model: MODEL, onSettlement: (s) => chat.push(s) });
  const stream: IProviderCallStatement[] = [];
  for await (const frame of target.chatStream(USER, {
    model: MODEL,
    onSettlement: (s) => stream.push(s),
  })) {
    expect(frame).toBeDefined();
  }
  return [...chat, ...stream].map((statement) => statement.cost);
}

function tokenMicroUsd(): number {
  const rates = ANTHROPIC_TABLES.price?.models[MODEL];
  if (!rates) throw new Error('the table row must exist');
  return Math.round(1000 * rates.inputPerMillion + 200 * rates.outputPerMillion);
}

describe('Anthropic call that searched', () => {
  it('states the per-search rate on every model row', () => {
    for (const [model, rates] of Object.entries(ANTHROPIC_TABLES.price?.models ?? {})) {
      expect(rates.unitRates, model).toEqual({ webSearch: 0.01 });
    }
  });

  it('adds the per-search fee to the token cost, from chat and chatStream', async () => {
    const expected = { status: 'estimated', amountMicroUsd: tokenMicroUsd() + 3 * 10_000 };
    expect(await costs(provider(3))).toEqual([expected, expected]);
  });

  it('prices a reply that did not search without a search charge', async () => {
    const expected = { status: 'estimated', amountMicroUsd: tokenMicroUsd() };
    expect(await costs(provider(undefined))).toEqual([expected, expected]);
    expect(await costs(provider(0))).toEqual([expected, expected]);
  });

  it('is unknown, not free, when the price states no search rate', async () => {
    const unrated = {
      [MODEL]: { price: { inputPerMillion: 3, outputPerMillion: 15 } },
    };
    const unknown = { status: 'unknown', reason: 'unit-unpriced' };
    expect(await costs(provider(2, unrated))).toEqual([unknown, unknown]);
    // The same price still prices a call that did not search.
    expect(await costs(provider(0, unrated))).toMatchObject([
      { status: 'estimated' },
      { status: 'estimated' },
    ]);
  });
});
