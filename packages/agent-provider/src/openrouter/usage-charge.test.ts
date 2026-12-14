import { createUserMessage } from '@robota-sdk/agent-core';
import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';

import { OpenRouterProvider } from './provider';

import type { IProviderCallStatement } from '@robota-sdk/agent-core';

const baseURL = 'https://openrouter.ai/api/v1';
const model = 'vendor/routed-model';
const messages = [createUserMessage('Hello')];
const fixture = { id: 'gen_1', model, created: 0 };
const usage = {
  prompt_tokens: 2,
  completion_tokens: 3,
  total_tokens: 5,
  cost_details: { upstream_inference_cost: 0.25 },
};
const charge = 0.0003;
const chargeMicroUsd = 300;
const unverified = { status: 'unknown', reason: 'unverified-endpoint' };
const unavailable = { status: 'unknown', reason: 'charge-unavailable' };
const raw = { promptTokens: 2, completionTokens: 3, totalTokens: 5 };

function createProvider(
  options: {
    baseUrl?: string;
    responseUrl?: string;
    redirected?: boolean;
    cost?: unknown;
    stream?: boolean;
    includeUsage?: boolean;
  } = {},
): OpenRouterProvider {
  const { includeUsage = true } = options;
  const cost = Object.hasOwn(options, 'cost') ? options.cost : charge;
  const completion = {
    ...fixture,
    object: 'chat.completion',
    choices: [
      { index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' },
    ],
    usage: { ...usage, cost },
  };
  const text = {
    ...fixture,
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: 'stop' }],
    usage: null,
  };
  const terminal = { ...text, choices: [], usage: { ...usage, cost } };
  const chunks = includeUsage ? [text, terminal, terminal] : [text];
  const fetch: typeof globalThis.fetch = async (url) => {
    const target = String(url);
    const response = options.stream
      ? new Response(
          chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        )
      : Response.json(completion);
    Object.defineProperty(response, 'url', { value: options.responseUrl ?? target });
    if (options.redirected) Object.defineProperty(response, 'redirected', { value: true });
    return response;
  };
  const client = new OpenAI({
    apiKey: 'synthetic',
    baseURL: options.baseUrl ?? baseURL,
    fetch,
    maxRetries: 0,
  });
  return new OpenRouterProvider({ client, defaultModel: model });
}

async function chatStatement(
  provider: OpenRouterProvider,
  onTextDelta?: (delta: string) => void,
): Promise<IProviderCallStatement> {
  const states: IProviderCallStatement[] = [];
  const reply = await provider.chat(messages, {
    ...(onTextDelta && { onTextDelta }),
    onSettlement: (statement) => states.push(statement),
  });
  expect(reply).not.toHaveProperty('usage');
  expect(states).toHaveLength(1);
  return states[0]!;
}

describe('OpenRouter Chat Completions charges', () => {
  it.each([
    [charge, chargeMicroUsd],
    [0, 0],
  ])(
    'states the reported charge (%s) as billed for the official endpoint',
    async (cost, amountMicroUsd) => {
      const statement = await chatStatement(createProvider({ cost }));
      expect(statement.cost).toEqual({ status: 'billed', amountMicroUsd });
      expect(statement.usage).toEqual(raw);
    },
  );

  it.each([
    ['https://lookalike.example/api/v1', undefined],
    ['http://openrouter.ai/api/v1', undefined],
    ['https://openrouter.ai/other', undefined],
    [baseURL, 'https://lookalike.example/api/v1/chat/completions'],
    [baseURL, ''],
  ])(
    'states an unverified endpoint for an unverified configured or response URL (%s, %s)',
    async (baseUrl, responseUrl) => {
      const statement = await chatStatement(createProvider({ baseUrl, responseUrl }));
      expect(statement.cost).toEqual(unverified);
    },
  );

  it('states an unverified endpoint for a redirected response', async () => {
    const statement = await chatStatement(createProvider({ redirected: true }));
    expect(statement.cost).toEqual(unverified);
  });

  it.each([undefined, null, -1, '0.3'])('does not state an invalid charge (%s)', async (cost) => {
    const statement = await chatStatement(createProvider({ cost }));
    expect(statement.cost).toEqual(unavailable);
  });

  it('charges the full assembled reply and one usage chunk when streaming', async () => {
    const provider = createProvider({ stream: true });
    let text = '';
    const statement = await chatStatement(provider, (delta) => {
      text += delta;
    });
    expect(text).toBe('Hello');
    expect(statement.cost).toEqual({ status: 'billed', amountMicroUsd: chargeMicroUsd });
    expect(statement.usage).toEqual(raw);

    const states: IProviderCallStatement[] = [];
    for await (const chunk of provider.chatStream(messages, {
      onSettlement: (s) => states.push(s),
    })) {
      expect(chunk).not.toHaveProperty('usage');
    }
    expect(states.map((s) => s.cost)).toEqual([
      { status: 'billed', amountMicroUsd: chargeMicroUsd },
    ]);
  });

  it('does not infer a charge from a stream without terminal usage', async () => {
    const statement = await chatStatement(
      createProvider({ stream: true, includeUsage: false }),
      () => undefined,
    );
    expect(statement).toEqual({ cost: unavailable });
  });
});
