import { createUserMessage } from '@robota-sdk/agent-core';
import { describe, expect, it, vi } from 'vitest';

import { QWEN_PROVIDER_BASE_URLS, QWEN_PROVIDER_RESPONSES_BASE_URLS, QwenProvider } from './index';

import type { IProviderCallStatement } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

const completion = {
  id: 'c1',
  object: 'chat.completion',
  created: 0,
  model: 'qwen-plus-answered',
  choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
};

const responsesReply = {
  id: 'resp_1',
  model: 'qwen3.6-plus',
  status: 'completed',
  output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }],
  usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
};

const responsesEvents = [
  { type: 'response.output_text.delta', delta: 'ok' },
  { type: 'response.completed', response: responsesReply },
];

async function* events(): AsyncIterable<unknown> {
  for (const event of responsesEvents) yield event;
}

async function* completionChunks(): AsyncIterable<unknown> {
  const base = { id: 'c1', object: 'chat.completion.chunk', created: 0, model: completion.model };
  yield {
    ...base,
    choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }],
    usage: null,
  };
  yield { ...base, choices: [], usage: completion.usage };
}

function clientOn(baseURL: string | undefined): OpenAI {
  return {
    ...(baseURL !== undefined && { baseURL }),
    chat: {
      completions: {
        create: vi
          .fn()
          .mockImplementation((body: { stream?: boolean }) =>
            body.stream ? completionChunks() : completion,
          ),
      },
    },
    responses: {
      create: vi
        .fn()
        .mockImplementation((body: { stream?: boolean }) =>
          body.stream ? events() : responsesReply,
        ),
    },
  } as unknown as OpenAI;
}

function chatProviderOn(baseURL: string | undefined): QwenProvider {
  return new QwenProvider({ client: clientOn(baseURL), defaultModel: 'qwen-plus' });
}

function responsesProviderOn(baseURL: string | undefined): QwenProvider {
  return new QwenProvider({
    client: clientOn(baseURL),
    defaultModel: 'qwen3.6-plus',
    builtInWebTools: { webSearch: true },
  });
}

describe('a completed Chat Completions reply', () => {
  it('names the model that answered', async () => {
    const reply = await chatProviderOn(undefined).chat([createUserMessage('hi')]);
    expect(reply.metadata?.['model']).toBe('qwen-plus-answered');
  });
});

describe('whether Qwen serves its own endpoint', () => {
  it.each(Object.values(QWEN_PROVIDER_BASE_URLS))('answers yes on %s', (url) => {
    expect(chatProviderOn(url).endpointIsVendorDefault()).toBe(true);
  });

  it.each([
    ['a gateway', 'https://gateway.example/v1'],
    ['an unreadable base URL', undefined],
  ])('answers no on %s', (_name, url) => {
    expect(chatProviderOn(url).endpointIsVendorDefault()).toBe(false);
  });
});

const NO_RATE = { status: 'unknown', reason: 'no-rate' } as const;
const WIRE_USAGE = { promptTokens: 2, completionTokens: 3, totalTokens: 5 };
const ask = [createUserMessage('hi')];

/** The statements one completed call and one streamed call state, and whether a reply leaked usage. */
async function statementsOf(
  provider: QwenProvider,
): Promise<{ chat: IProviderCallStatement[]; stream: IProviderCallStatement[] }> {
  const chat: IProviderCallStatement[] = [];
  const reply = await provider.chat(ask, { onSettlement: (s) => chat.push(s) });
  expect(reply).not.toHaveProperty('usage');
  expect(reply.metadata ?? {}).not.toHaveProperty('usageProvenance');

  const stream: IProviderCallStatement[] = [];
  for await (const frame of provider.chatStream(ask, { onSettlement: (s) => stream.push(s) })) {
    expect(frame).not.toHaveProperty('usage');
    expect(frame.metadata ?? {}).not.toHaveProperty('usageProvenance');
  }
  return { chat, stream };
}

describe('the cost Qwen states on Chat Completions', () => {
  it.each<[string, string | undefined]>([
    ['a custom base URL', 'https://gateway.example/v1'],
    ['an unreadable base URL', undefined],
    ...Object.values(QWEN_PROVIDER_BASE_URLS).map((url): [string, string | undefined] => [
      url,
      url,
    ]),
  ])('has no rate on %s: Qwen registers no prices', async (_name, url) => {
    const { chat, stream } = await statementsOf(chatProviderOn(url));
    expect(chat).toEqual([{ usage: WIRE_USAGE, cost: NO_RATE }]);
    expect(stream).toHaveLength(1);
    expect(stream[0]?.cost).toEqual(NO_RATE);
  });
});

describe('the cost Qwen states on its Responses surface', () => {
  it.each<[string, string | undefined]>([
    ['a custom base URL', 'https://gateway.example/v1'],
    ['an unreadable base URL', undefined],
    ...Object.values(QWEN_PROVIDER_RESPONSES_BASE_URLS).map((url): [string, string | undefined] => [
      url,
      url,
    ]),
  ])('has no rate on %s, completed and streamed', async (_name, url) => {
    const { chat, stream } = await statementsOf(responsesProviderOn(url));
    expect(chat).toEqual([{ usage: WIRE_USAGE, cost: NO_RATE }]);
    expect(stream).toEqual([{ usage: WIRE_USAGE, cost: NO_RATE }]);
  });

  it('flags a stream that ended before its terminal event as incomplete', async () => {
    const cutOff = {
      chat: { completions: { create: vi.fn() } },
      responses: {
        create: vi.fn().mockImplementation(async function* () {
          yield { type: 'response.output_text.delta', delta: 'cut off' };
        }),
      },
    } as unknown as OpenAI;
    const provider = new QwenProvider({
      client: cutOff,
      defaultModel: 'qwen3.6-plus',
      builtInWebTools: { webSearch: true },
    });
    const states: IProviderCallStatement[] = [];
    for await (const frame of provider.chatStream(ask, { onSettlement: (s) => states.push(s) })) {
      expect(frame).not.toHaveProperty('usage');
    }
    expect(states).toEqual([{ usage: { incomplete: true }, cost: NO_RATE }]);
  });
});
