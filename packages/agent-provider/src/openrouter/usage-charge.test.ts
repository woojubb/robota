import { createUserMessage, verifiedProviderCallUsage } from '@robota-sdk/agent-core';
import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';

import { OpenRouterProvider } from './provider';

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

describe('OpenRouter Chat Completions charges', () => {
  it.each([charge, 0])(
    'attests the reported charge (%s) for the official endpoint',
    async (cost) => {
      const reply = await createProvider({ cost }).chat(messages);
      expect(verifiedProviderCallUsage(reply)).toMatchObject({
        billedCostUsd: cost,
        totalTokens: 5,
      });
      expect(verifiedProviderCallUsage(structuredClone(reply))).not.toHaveProperty('billedCostUsd');
    },
  );

  it.each([
    ['https://lookalike.example/api/v1', undefined],
    ['http://openrouter.ai/api/v1', undefined],
    ['https://openrouter.ai/other', undefined],
    [baseURL, 'https://lookalike.example/api/v1/chat/completions'],
    [baseURL, ''],
  ])(
    'states an unknown charge for an unverified configured or response URL (%s, %s)',
    async (baseUrl, responseUrl) => {
      const reply = await createProvider({ baseUrl, responseUrl }).chat(messages);
      expect(verifiedProviderCallUsage(reply).billedCostUsd).toBeNull();
    },
  );

  it('states an unknown charge for a redirected response', async () => {
    const reply = await createProvider({ redirected: true }).chat(messages);
    expect(verifiedProviderCallUsage(reply).billedCostUsd).toBeNull();
  });

  it.each([undefined, null, -1, '0.3'])('does not attest an invalid charge (%s)', async (cost) => {
    const reply = await createProvider({ cost }).chat(messages);
    expect(verifiedProviderCallUsage(reply).billedCostUsd).toBeNull();
  });

  it('charges the full assembled reply and one usage chunk when streaming', async () => {
    const provider = createProvider({ stream: true });
    let text = '';
    const reply = await provider.chat(messages, {
      onTextDelta: (delta) => {
        text += delta;
      },
    });
    expect(text).toBe('Hello');
    expect(verifiedProviderCallUsage(reply)).toMatchObject({
      billedCostUsd: charge,
      totalTokens: 5,
    });

    const charges: number[] = [];
    for await (const chunk of provider.chatStream(messages)) {
      const billed = verifiedProviderCallUsage(chunk).billedCostUsd;
      if (typeof billed === 'number') charges.push(billed);
    }
    expect(charges).toEqual([charge]);
  });

  it('does not infer a charge from a stream without terminal usage', async () => {
    const reply = await createProvider({ stream: true, includeUsage: false }).chat(messages, {
      onTextDelta: () => undefined,
    });
    expect(verifiedProviderCallUsage(reply)).toEqual({ provenance: 'absent' });
  });
});
