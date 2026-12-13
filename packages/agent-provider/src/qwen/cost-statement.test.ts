import { createUserMessage, verifiedProviderCallUsage } from '@robota-sdk/agent-core';
import { describe, expect, it, vi } from 'vitest';

import { QWEN_PROVIDER_BASE_URLS, QWEN_PROVIDER_RESPONSES_BASE_URLS, QwenProvider } from './index';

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

function clientOn(baseURL: string | undefined): OpenAI {
  return {
    ...(baseURL !== undefined && { baseURL }),
    chat: { completions: { create: vi.fn().mockResolvedValue(completion) } },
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

describe('the cost Qwen states on Chat Completions', () => {
  it.each([
    ['a custom base URL', 'https://gateway.example/v1'],
    ['an unreadable base URL', undefined],
  ])('is unknown on %s', async (_name, url) => {
    const reply = await chatProviderOn(url).chat([createUserMessage('hi')]);
    expect(verifiedProviderCallUsage(reply)).toMatchObject({ estimatedCostUsd: null });
  });

  it.each(Object.values(QWEN_PROVIDER_BASE_URLS))('states nothing on %s', async (url) => {
    const reply = await chatProviderOn(url).chat([createUserMessage('hi')]);
    expect(verifiedProviderCallUsage(reply)).not.toHaveProperty('estimatedCostUsd');
  });
});

describe('the cost Qwen states on its Responses surface', () => {
  const ask = [createUserMessage('hi')];

  it.each([
    ['a custom base URL', 'https://gateway.example/v1'],
    ['an unreadable base URL', undefined],
  ])('is unknown on %s, completed and streamed', async (_name, url) => {
    const completed = await responsesProviderOn(url).chat(ask);
    expect(verifiedProviderCallUsage(completed)).toMatchObject({ estimatedCostUsd: null });

    const streamedFrames = [];
    for await (const frame of responsesProviderOn(url).chatStream(ask)) streamedFrames.push(frame);
    expect(verifiedProviderCallUsage(streamedFrames.at(-1))).toMatchObject({
      estimatedCostUsd: null,
    });
  });

  it.each(Object.values(QWEN_PROVIDER_RESPONSES_BASE_URLS))(
    'states nothing on %s, completed and streamed',
    async (url) => {
      const completed = await responsesProviderOn(url).chat(ask);
      expect(verifiedProviderCallUsage(completed)).not.toHaveProperty('estimatedCostUsd');

      const streamedFrames = [];
      for await (const frame of responsesProviderOn(url).chatStream(ask))
        streamedFrames.push(frame);
      expect(verifiedProviderCallUsage(streamedFrames.at(-1))).not.toHaveProperty(
        'estimatedCostUsd',
      );
    },
  );
});
