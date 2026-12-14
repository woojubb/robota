/**
 * What an Anthropic call states about its cost, driven through the real SDK client with a stubbed
 * transport: the SDK decides the effective base URL (option, default or `ANTHROPIC_BASE_URL`), so
 * the origin rule is exercised as it runs, with no network.
 */

import Anthropic from '@anthropic-ai/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AnthropicProvider } from '../provider';
import { ANTHROPIC_TABLES } from '../models';

import type { IProviderCallStatement, TUniversalMessage } from '@robota-sdk/agent-core';

const MODEL = 'claude-sonnet-4-6';
const USER: TUniversalMessage[] = [
  { id: '1', role: 'user', content: 'test', state: 'complete', timestamp: new Date() },
];

/** One streamed answer: 400 uncached + 9000 cache read + 600 cache write prompt tokens, 200 out. */
function sse(): string {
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
          usage: {
            input_tokens: 400,
            output_tokens: 1,
            cache_read_input_tokens: 9000,
            cache_creation_input_tokens: 600,
          },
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
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 200 } },
    ],
    ['message_stop', { type: 'message_stop' }],
  ];
  return events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}

function transport(): typeof fetch {
  return vi.fn(async () => {
    return new Response(sse(), {
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'request-id': 'req_wire_1' },
    });
  }) as unknown as typeof fetch;
}

function providerOn(options: { baseURL?: string } = {}): AnthropicProvider {
  const client = new Anthropic({ apiKey: 'test-key', fetch: transport(), ...options });
  return new AnthropicProvider({ client });
}

async function chatStatement(provider: AnthropicProvider): Promise<{
  statement: IProviderCallStatement;
  reply: TUniversalMessage;
}> {
  const states: IProviderCallStatement[] = [];
  const reply = await provider.chat(USER, {
    model: MODEL,
    onSettlement: (statement) => states.push(statement),
  });
  expect(states).toHaveLength(1);
  return { statement: states[0]!, reply };
}

async function streamStatement(provider: AnthropicProvider): Promise<IProviderCallStatement> {
  const states: IProviderCallStatement[] = [];
  for await (const chunk of provider.chatStream(USER, {
    model: MODEL,
    onSettlement: (statement) => states.push(statement),
  })) {
    expect(chunk).not.toHaveProperty('usage');
  }
  expect(states).toHaveLength(1);
  return states[0]!;
}

/** The expected micro-USD, by hand from the table's own rates: 400 uncached, 9000 read, 600 write, 200 out. */
function expectedMicroUsd(): number {
  const rates = ANTHROPIC_TABLES.price?.models[MODEL];
  if (
    !rates ||
    rates.cacheReadPerMillion === undefined ||
    rates.cacheWritePerMillion === undefined
  ) {
    throw new Error('the table row must carry cache rates');
  }
  return Math.round(
    400 * rates.inputPerMillion +
      9000 * rates.cacheReadPerMillion +
      600 * rates.cacheWritePerMillion +
      200 * rates.outputPerMillion,
  );
}

const WHOLE_PROMPT = {
  promptTokens: 10_000,
  completionTokens: 200,
  totalTokens: 10_200,
  cacheReadTokens: 9000,
  cacheWriteTokens: 600,
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Anthropic call statement cost', () => {
  it('estimates the cost with the cache rates on the vendor origin, from chat and chatStream', async () => {
    expect(expectedMicroUsd()).toBe(9150);
    const { statement, reply } = await chatStatement(
      providerOn({ baseURL: 'https://api.anthropic.com' }),
    );

    expect(statement.usage).toEqual(WHOLE_PROMPT);
    expect(statement.cost).toEqual({ status: 'estimated', amountMicroUsd: expectedMicroUsd() });
    expect(statement.requestId).toBe('req_wire_1');

    const streamed = await streamStatement(providerOn({ baseURL: 'https://api.anthropic.com' }));
    expect(streamed.usage).toEqual(WHOLE_PROMPT);
    expect(streamed.cost).toEqual({ status: 'estimated', amountMicroUsd: expectedMicroUsd() });
    expect(streamed.requestId).toBe('req_wire_1');

    expect(reply).not.toHaveProperty('usage');
    expect(reply.metadata).not.toHaveProperty('providerRequestId');
    expect(reply.metadata).not.toHaveProperty('inputTokens');
    expect(reply.metadata).not.toHaveProperty('usageProvenance');
  });

  it('states an unverified endpoint when the client points at another origin', async () => {
    const provider = providerOn({ baseURL: 'https://gateway.example.test' });
    const { statement } = await chatStatement(provider);
    expect(statement.usage).toEqual(WHOLE_PROMPT);
    expect(statement.cost).toEqual({ status: 'unknown', reason: 'unverified-endpoint' });

    const streamed = await streamStatement(providerOn({ baseURL: 'https://gateway.example.test' }));
    expect(streamed.cost).toEqual({ status: 'unknown', reason: 'unverified-endpoint' });
  });

  it('states an unverified endpoint when the base URL came from the environment', async () => {
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://proxy.example.test');
    const { statement } = await chatStatement(providerOn());
    expect(statement.cost).toEqual({ status: 'unknown', reason: 'unverified-endpoint' });

    const streamed = await streamStatement(providerOn());
    expect(streamed.cost).toEqual({ status: 'unknown', reason: 'unverified-endpoint' });
  });
});
