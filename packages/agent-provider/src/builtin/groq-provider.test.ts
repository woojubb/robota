import { createUserMessage, verifiedProviderCallUsage } from '@robota-sdk/agent-core';
import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';

import { GroqProvider } from '../groq/index';
import { OpenAIProvider } from '../openai/index';

const baseURL = 'https://api.groq.com/openai/v1';
const model = 'openai/gpt-oss-20b';
const usage = {
  prompt_tokens: 1_000,
  completion_tokens: 420,
  total_tokens: 1_420,
  prompt_tokens_details: { cached_tokens: 600 },
};
const completion = {
  id: 'chatcmpl_synthetic',
  object: 'chat.completion',
  created: 0,
  model,
  choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
  usage,
};
const text = {
  id: 'chatcmpl_synthetic',
  object: 'chat.completion.chunk',
  created: 0,
  model,
  choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: null }],
  usage: null,
};
const nativeTerminal = {
  ...text,
  choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
  x_groq: { id: 'req_synthetic', usage },
};

function client(): OpenAI {
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const body: unknown = JSON.parse(String(init?.body));
    const streaming =
      typeof body === 'object' && body !== null && 'stream' in body && body.stream === true;
    const response = streaming
      ? new Response(
          [text, nativeTerminal].map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') +
            'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        )
      : Response.json(completion);
    Object.defineProperty(response, 'url', { value: String(url) });
    return response;
  };
  return new OpenAI({ apiKey: 'synthetic', baseURL, fetch, maxRetries: 0 });
}

const messages = [createUserMessage('Hello')];

describe('an openai provider pointed at the Groq URL', () => {
  const provider = new OpenAIProvider({
    client: client(),
    defaultModel: model,
    apiSurface: 'chat-completions',
  });

  it('states the cost unknown, even for the exact priced shape', async () => {
    const bill = verifiedProviderCallUsage(await provider.chat(messages));
    expect(bill).toMatchObject({
      promptTokens: 1_000,
      cacheReadTokens: 600,
      estimatedCostUsd: null,
    });
    expect(bill).not.toHaveProperty('billedCostUsd');
  });

  it('adds no veto: an ineligible request is unknown too', async () => {
    const flex = new OpenAIProvider({
      client: client(),
      defaultModel: model,
      apiSurface: 'chat-completions',
      extraBody: { service_tier: 'flex' },
    });
    expect(verifiedProviderCallUsage(await flex.chat(messages))).toMatchObject({
      estimatedCostUsd: null,
    });
  });

  it('does not fold the nested stream usage into the chunk', async () => {
    const reply = await provider.chat(messages, { onTextDelta: () => undefined });
    expect(reply.content).toBe('Hello');
    const bill = verifiedProviderCallUsage(reply);
    expect(bill.promptTokens).toBeUndefined();
    expect(bill).not.toHaveProperty('estimatedCostUsd');
  });
});

describe('a groq provider on the same wire', () => {
  it('estimates the call and folds the nested stream usage', async () => {
    const groq = new GroqProvider({ client: client(), defaultModel: model });
    expect(verifiedProviderCallUsage(await groq.chat(messages)).estimatedCostUsd).toBeCloseTo(
      0.000274,
      12,
    );
    const streamed = verifiedProviderCallUsage(
      await groq.chat(messages, { onTextDelta: () => undefined }),
    );
    expect(streamed).toMatchObject({ promptTokens: 1_000, cacheReadTokens: 600 });
    expect(streamed.estimatedCostUsd).toBeCloseTo(0.000274, 12);
  });
});
