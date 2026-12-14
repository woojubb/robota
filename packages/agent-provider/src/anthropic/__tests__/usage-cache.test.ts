/**
 * The API reports `input_tokens` as the uncached remainder of the prompt and the cache read and
 * cache write beside it. The recorded input is the whole prompt with the cache read a subset of it,
 * so these tests pin the sum and the subset on every path that states a provider call's usage.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IProviderCallStatement, TUniversalMessage } from '@robota-sdk/agent-core';

vi.mock('@anthropic-ai/sdk', () => {
  const MockAnthropic = vi.fn().mockImplementation(() => ({
    messages: { create: vi.fn() },
  }));
  return { default: MockAnthropic };
});

import Anthropic from '@anthropic-ai/sdk';
import { AnthropicProvider } from '../provider';
import { countAnthropicUsage } from '../usage';
import type { IAnthropicUsage } from '../types/api-types';

function streamOf(
  start: Record<string, unknown>,
  endUsage: Record<string, unknown> = { output_tokens: 50 },
  onYield?: (index: number) => void,
): AsyncIterable<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [
    { type: 'message_start', message: { usage: start, model: 'claude-sonnet-4-6' } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: endUsage },
  ];
  return {
    async *[Symbol.asyncIterator]() {
      for (const [index, event] of events.entries()) {
        onYield?.(index);
        yield event;
      }
    },
  } as AsyncIterable<Record<string, unknown>>;
}

describe('countAnthropicUsage', () => {
  it('adds the cache read and write back to the uncached remainder and reports the read', () => {
    const usage: IAnthropicUsage = {
      input_tokens: 40,
      output_tokens: 7,
      cache_read_input_tokens: 900,
      cache_creation_input_tokens: 60,
    };
    expect(countAnthropicUsage(usage)).toEqual({
      inputTokens: 1000,
      outputTokens: 7,
      cacheReadTokens: 900,
      cacheWriteTokens: 60,
    });
  });

  it('reports a cache read of zero as a read of zero', () => {
    expect(
      countAnthropicUsage({
        input_tokens: 10,
        output_tokens: 1,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      }),
    ).toEqual({
      inputTokens: 10,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
  });

  it('counts a cache write without inventing a cache read', () => {
    const counts = countAnthropicUsage({
      input_tokens: 10,
      output_tokens: 1,
      cache_creation_input_tokens: 500,
    });
    expect(counts).toEqual({ inputTokens: 510, outputTokens: 1, cacheWriteTokens: 500 });
    expect(counts).not.toHaveProperty('cacheReadTokens');
  });

  it('treats null and omitted cache fields as not reported', () => {
    const nulls = countAnthropicUsage({
      input_tokens: 10,
      output_tokens: 1,
      cache_read_input_tokens: null,
      cache_creation_input_tokens: null,
    });
    const omitted = countAnthropicUsage({ input_tokens: 10, output_tokens: 1 });
    expect(nulls).toEqual({ inputTokens: 10, outputTokens: 1 });
    expect(omitted).toEqual({ inputTokens: 10, outputTokens: 1 });
    expect(nulls).not.toHaveProperty('cacheReadTokens');
    expect(nulls).not.toHaveProperty('cacheWriteTokens');
  });
});

describe('Anthropic streamed response usage', () => {
  let provider: AnthropicProvider;
  let mockClient: { messages: { create: ReturnType<typeof vi.fn> } };

  const userMessage: TUniversalMessage[] = [
    { id: '1', role: 'user', content: 'test', state: 'complete', timestamp: new Date() },
  ];

  /** The one statement a chat() call states, with the reply it returned. */
  async function statedBy(
    options: { signal?: AbortSignal } = {},
  ): Promise<{ statement: IProviderCallStatement; reply: TUniversalMessage }> {
    const states: IProviderCallStatement[] = [];
    const reply = await provider.chat(userMessage, {
      model: 'claude-sonnet-4-6',
      ...options,
      onSettlement: (statement) => states.push(statement),
    });
    expect(states).toHaveLength(1);
    return { statement: states[0]!, reply };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockClient = { messages: { create: vi.fn() } };
    provider = new AnthropicProvider({ client: mockClient as unknown as Anthropic });
  });

  it('states the whole prompt and the cache parts of a completed call, and none on the reply', async () => {
    mockClient.messages.create.mockResolvedValue(
      streamOf({
        input_tokens: 40,
        output_tokens: 0,
        cache_read_input_tokens: 900,
        cache_creation_input_tokens: 60,
      }),
    );
    const { statement, reply } = await statedBy();

    expect(statement.usage).toEqual({
      promptTokens: 1000,
      completionTokens: 50,
      totalTokens: 1050,
      cacheReadTokens: 900,
      cacheWriteTokens: 60,
    });
    expect(reply.metadata).not.toHaveProperty('inputTokens');
    expect(reply.metadata).not.toHaveProperty('usageProvenance');
    expect(reply).not.toHaveProperty('usage');
  });

  it('states no cache read when the stream reported none', async () => {
    mockClient.messages.create.mockResolvedValue(streamOf({ input_tokens: 40, output_tokens: 0 }));
    const { statement } = await statedBy();

    expect(statement.usage).toEqual({ promptTokens: 40, completionTokens: 50, totalTokens: 90 });
    expect(statement.usage).not.toHaveProperty('cacheReadTokens');
  });

  it('takes the input count from the closing delta when the start reported zero', async () => {
    mockClient.messages.create.mockResolvedValue(
      streamOf({ input_tokens: 0, output_tokens: 0 }, { input_tokens: 1019, output_tokens: 4 }),
    );
    const { statement } = await statedBy();

    expect(statement.usage).toEqual({
      promptTokens: 1019,
      completionTokens: 4,
      totalTokens: 1023,
    });
  });

  it('keeps the start counts when the closing delta reports only output tokens', async () => {
    mockClient.messages.create.mockResolvedValue(
      streamOf({ input_tokens: 500, output_tokens: 0, cache_read_input_tokens: 300 }),
    );
    const { statement } = await statedBy();

    expect(statement.usage).toMatchObject({
      promptTokens: 800,
      completionTokens: 50,
      cacheReadTokens: 300,
    });
  });

  it('uses the larger cache read when the closing delta reports more than the start', async () => {
    mockClient.messages.create.mockResolvedValue(
      streamOf(
        { input_tokens: 100, output_tokens: 0, cache_read_input_tokens: 300 },
        { output_tokens: 5, cache_read_input_tokens: 900, cache_creation_input_tokens: null },
      ),
    );
    const { statement } = await statedBy();

    expect(statement.usage).toMatchObject({ promptTokens: 1000, cacheReadTokens: 900 });
  });

  it('states the cache read of a call that was cut short, flagged incomplete', async () => {
    const controller = new AbortController();
    mockClient.messages.create.mockResolvedValue(
      streamOf(
        {
          input_tokens: 40,
          output_tokens: 0,
          cache_read_input_tokens: 900,
          cache_creation_input_tokens: 60,
        },
        { output_tokens: 50 },
        // Abort while the text delta is being read: the call started, so its prompt was processed.
        (index) => {
          if (index === 2) controller.abort();
        },
      ),
    );
    const { statement, reply } = await statedBy({ signal: controller.signal });

    expect(statement.usage).toMatchObject({
      promptTokens: 1000,
      cacheReadTokens: 900,
      incomplete: true,
    });
    expect(statement.cost).toEqual({ status: 'unknown', reason: 'unverified-endpoint' });
    expect(reply.metadata).toMatchObject({ stopReason: 'aborted' });
    expect(reply.metadata).not.toHaveProperty('usageProvenance');
  });

  it('flags a stream that never reached its closing usage event as incomplete', async () => {
    const events = [
      {
        type: 'message_start',
        message: { usage: { input_tokens: 40, output_tokens: 0 }, model: 'm' },
      },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello' } },
    ];
    mockClient.messages.create.mockResolvedValue(
      (async function* () {
        yield* events;
      })(),
    );
    const { statement } = await statedBy();

    expect(statement.usage).toMatchObject({ promptTokens: 40, incomplete: true });
  });

  it('states no usage key when the stream carried no usage event', async () => {
    mockClient.messages.create.mockResolvedValue(
      (async function* () {
        yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } };
      })(),
    );
    const { statement } = await statedBy();

    expect(statement).not.toHaveProperty('usage');
  });

  it('states once from chatStream and yields no frame that only carries usage', async () => {
    mockClient.messages.create.mockResolvedValue(
      streamOf({ input_tokens: 40, output_tokens: 0, cache_read_input_tokens: 900 }),
    );
    const states: IProviderCallStatement[] = [];
    const chunks: TUniversalMessage[] = [];
    for await (const chunk of provider.chatStream(userMessage, {
      model: 'claude-sonnet-4-6',
      onSettlement: (statement) => states.push(statement),
    })) {
      chunks.push(chunk);
    }

    expect(chunks.map((chunk) => chunk.content)).toEqual(['hello']);
    expect(chunks[0]).not.toHaveProperty('usage');
    expect(states).toHaveLength(1);
    expect(states[0]?.usage).toEqual({
      promptTokens: 940,
      completionTokens: 50,
      totalTokens: 990,
      cacheReadTokens: 900,
    });
  });
});
