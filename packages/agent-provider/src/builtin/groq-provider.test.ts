import { createUserMessage } from '@robota-sdk/agent-core';
import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';

import { GroqProvider } from '../groq/index';
import { OpenAIProvider } from '../openai/index';

import type { IChatOptions, IProviderCallStatement } from '@robota-sdk/agent-core';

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
const rawUsage = {
  promptTokens: 1_000,
  completionTokens: 420,
  totalTokens: 1_420,
  cacheReadTokens: 600,
};

interface IStatingProvider {
  chat(messages: ReturnType<typeof createUserMessage>[], options?: IChatOptions): Promise<unknown>;
}

/** The one statement of a call. */
async function statementOf(
  provider: IStatingProvider,
  options: IChatOptions = {},
): Promise<IProviderCallStatement> {
  const states: IProviderCallStatement[] = [];
  const reply = await provider.chat(messages, { ...options, onSettlement: (s) => states.push(s) });
  expect(reply).not.toHaveProperty('usage');
  expect(states).toHaveLength(1);
  return states[0]!;
}

describe('an openai provider pointed at the Groq URL', () => {
  const provider = new OpenAIProvider({
    client: client(),
    defaultModel: model,
    apiSurface: 'chat-completions',
  });

  it('states the cost unverified, even for the exact priced shape', async () => {
    const statement = await statementOf(provider);
    expect(statement.usage).toEqual(rawUsage);
    expect(statement.cost).toEqual({ status: 'unknown', reason: 'unverified-endpoint' });
  });

  it('adds no veto: an ineligible request is unverified too', async () => {
    const flex = new OpenAIProvider({
      client: client(),
      defaultModel: model,
      apiSurface: 'chat-completions',
      extraBody: { service_tier: 'flex' },
    });
    expect((await statementOf(flex)).cost).toEqual({
      status: 'unknown',
      reason: 'unverified-endpoint',
    });
  });

  it('does not fold the nested stream usage into the chunk', async () => {
    const states: IProviderCallStatement[] = [];
    const reply = await provider.chat(messages, {
      onTextDelta: () => undefined,
      onSettlement: (s) => states.push(s),
    });
    expect(reply.content).toBe('Hello');
    expect(states).toHaveLength(1);
    expect(states[0]).not.toHaveProperty('usage');
    expect(states[0]!.cost).toEqual({ status: 'unknown', reason: 'unverified-endpoint' });
  });
});

describe('a groq provider on the same wire', () => {
  it('estimates the call and folds the nested stream usage', async () => {
    const groq = new GroqProvider({ client: client(), defaultModel: model });
    const estimated = { status: 'estimated', amountMicroUsd: 274 };
    expect(await statementOf(groq)).toEqual({ usage: rawUsage, cost: estimated });
    expect(await statementOf(groq, { onTextDelta: () => undefined })).toEqual({
      usage: rawUsage,
      cost: estimated,
    });
  });
});
