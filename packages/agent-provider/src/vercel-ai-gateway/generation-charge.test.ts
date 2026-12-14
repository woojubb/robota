import { createUserMessage } from '@robota-sdk/agent-core';
import { describe, expect, it, vi } from 'vitest';

import { VercelAIGatewayProvider } from './provider';

import type { IChatOptions, IProviderCallStatement } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

const baseUrl = 'https://ai-gateway.vercel.sh/v1';
const generationId = 'gen_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const otherId = 'gen_01ARZ3NDEKTSV4RRFFQ69G5FAW';
const model = 'openai/gpt-oss-20b';
const messages = [createUserMessage('Hello')];
const charge = 0.0000038;
// A stated charge is rounded up once to a whole micro-USD: 3.8 becomes 4.
const chargeMicroUsd = 4;
const billedCost = { status: 'billed', amountMicroUsd: chargeMicroUsd };
const unavailable = { status: 'unknown', reason: 'charge-unavailable' };
const unverified = { status: 'unknown', reason: 'unverified-endpoint' };
const requestId = 'synthetic-transport-request';
const usage = {
  prompt_tokens: 2,
  completion_tokens: 3,
  total_tokens: 5,
  prompt_tokens_details: { cached_tokens: 1 },
  cost: charge,
  is_byok: false,
};
const completion = {
  id: generationId,
  model,
  created: 0,
  object: 'chat.completion',
  choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
  usage,
};
const contentChunk = {
  id: generationId,
  model,
  created: 0,
  object: 'chat.completion.chunk',
  choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: 'stop' }],
  usage: null,
};
const terminalChunk = { ...contentChunk, choices: [], usage };

async function* frames(items: object[]): AsyncGenerator<object> {
  for (const item of items) yield structuredClone(item);
}

/** A client double that answers from the gateway's own URL; its `create` is the only request path. */
function wireProvider(
  options: {
    configuredUrl?: string;
    completion?: object;
    chunks?: object[];
    responseUrl?: string;
  } = {},
) {
  const create = vi.fn((params: { stream?: boolean }) => {
    const data = params.stream
      ? frames(options.chunks ?? [])
      : structuredClone(options.completion ?? completion);
    const response = {
      url: options.responseUrl ?? `${options.configuredUrl ?? baseUrl}/chat/completions`,
      redirected: false,
      headers: new Headers({ 'x-request-id': requestId }),
    };
    const promise = Promise.resolve(data) as Promise<unknown> & { withResponse?: () => unknown };
    promise.withResponse = async () => ({ data, response, request_id: requestId });
    return promise;
  });
  const client = {
    baseURL: options.configuredUrl ?? baseUrl,
    chat: { completions: { create } },
  } as unknown as OpenAI;
  return { provider: new VercelAIGatewayProvider({ client, defaultModel: model }), create };
}

type TProvider = ReturnType<typeof wireProvider>['provider'];

/** The reply and the one statement of a call; the reply carries no usage or request id. */
async function call(
  provider: TProvider,
  options: IChatOptions = {},
): Promise<{ reply: Awaited<ReturnType<TProvider['chat']>>; statement: IProviderCallStatement }> {
  const states: IProviderCallStatement[] = [];
  const reply = await provider.chat(messages, { ...options, onSettlement: (s) => states.push(s) });
  expect(reply).not.toHaveProperty('usage');
  expect(reply.metadata).not.toHaveProperty('providerRequestId');
  expect(states).toHaveLength(1);
  return { reply, statement: states[0]! };
}

const streamed = { onTextDelta: () => undefined };

describe('Vercel AI Gateway charges stated in the reply usage', () => {
  it.each([
    [charge, chargeMicroUsd],
    [0, 0],
  ])('bills a completion the cost the usage states (%s)', async (cost, amountMicroUsd) => {
    const { provider, create } = wireProvider({
      completion: { ...completion, usage: { ...usage, cost } },
    });
    const { reply, statement } = await call(provider);
    expect(reply).toMatchObject({ content: 'Hello' });
    expect(statement).toEqual({
      usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5, cacheReadTokens: 1 },
      cost: { status: 'billed', amountMicroUsd },
      requestId,
    });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('bills a stream on its terminal usage frame and keeps raw observations', async () => {
    const { provider, create } = wireProvider({ chunks: [contentChunk, terminalChunk] });
    const rawResponses: unknown[] = [];
    let text = '';
    const { statement } = await call(provider, {
      onTextDelta: (delta) => {
        text += delta;
      },
      onProviderNativeRawPayload: (event) => {
        if (event.payloadKind === 'stream_event') rawResponses.push(event.payload);
      },
    });
    expect(text).toBe('Hello');
    expect(rawResponses).toEqual([contentChunk, terminalChunk]);
    expect(statement.cost).toEqual(billedCost);
    expect(statement.requestId).toBe(requestId);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('states exactly one charge when the terminal usage frame repeats', async () => {
    const { provider, create } = wireProvider({
      chunks: [contentChunk, terminalChunk, terminalChunk],
    });
    const states: IProviderCallStatement[] = [];
    const frames: { content: string }[] = [];
    for await (const chunk of provider.chatStream(messages, {
      onSettlement: (s) => states.push(s),
    })) {
      frames.push(chunk as { content: string });
      expect(chunk).not.toHaveProperty('usage');
    }
    expect(frames.map((chunk) => chunk.content).join('')).toBe('Hello');
    expect(frames).toHaveLength(1);
    expect(states.map((s) => s.cost)).toEqual([billedCost]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: 'bring-your-own-key', usage: { ...usage, is_byok: true } },
    { name: 'no is_byok', usage: { ...usage, is_byok: undefined } },
    { name: 'no cost', usage: { ...usage, cost: undefined } },
    { name: 'negative cost', usage: { ...usage, cost: -0.1 } },
    { name: 'NaN cost', usage: { ...usage, cost: Number.NaN } },
    { name: 'string cost', usage: { ...usage, cost: '0.1' } },
    { name: 'inconsistent total', usage: { ...usage, total_tokens: 7 } },
  ])('keeps the reply but states the charge unavailable for $name', async ({ usage: stated }) => {
    const { provider } = wireProvider({ completion: { ...completion, usage: stated } });
    const completed = await call(provider);
    expect(completed.reply.content).toBe('Hello');
    expect(completed.statement.cost).toEqual(unavailable);
    const streaming = wireProvider({ chunks: [contentChunk, { ...terminalChunk, usage: stated }] });
    const answered = await call(streaming.provider, streamed);
    expect(answered.statement.cost).toEqual(unavailable);
  });

  it('states a total that disagrees with its parts raw', async () => {
    const { provider } = wireProvider({
      completion: { ...completion, usage: { ...usage, total_tokens: 7 } },
    });
    const { statement } = await call(provider);
    expect(statement.usage).toMatchObject({ promptTokens: 2, completionTokens: 3, totalTokens: 7 });
  });

  it.each([
    { ...completion, id: 'chatcmpl-ordinary' },
    { ...completion, model: 'vendor/other' },
  ])(
    'states the charge unavailable for a completion with a mismatched anchor (%j)',
    async (response) => {
      const { provider } = wireProvider({ completion: response });
      expect((await call(provider)).statement.cost).toEqual(unavailable);
    },
  );

  it.each([
    { ...terminalChunk, id: otherId },
    { ...terminalChunk, model: 'vendor/other' },
    { ...terminalChunk, usage: { ...usage, completion_tokens: 4, total_tokens: 6 } },
    { ...terminalChunk, usage: { ...usage, cost: charge * 2 } },
  ])('leaves a stream unbilled when a later frame disagrees (%j)', async (conflict) => {
    const { provider } = wireProvider({ chunks: [contentChunk, terminalChunk, conflict] });
    const { reply, statement } = await call(provider, streamed);
    expect(reply.content).toBe('Hello');
    expect(statement.cost).toEqual(unavailable);
  });

  it('does not treat earlier usage as final when content follows it', async () => {
    const toolCall = {
      id: 'synthetic-tool',
      type: 'function',
      function: { name: 'lookup', arguments: '{}' },
    };
    const lateTool = {
      ...contentChunk,
      choices: [
        {
          index: 0,
          delta: { tool_calls: [{ ...toolCall, index: 0 }] },
          finish_reason: 'tool_calls',
        },
      ],
    };
    const { provider } = wireProvider({ chunks: [contentChunk, terminalChunk, lateTool] });
    const { reply, statement } = await call(provider, streamed);
    expect(reply).toMatchObject({ content: 'Hello', toolCalls: [toolCall] });
    expect(statement.cost).toEqual(unavailable);
  });

  it('states no usage and no charge for a stream without its terminal usage', async () => {
    const { provider } = wireProvider({ chunks: [contentChunk] });
    const { reply, statement } = await call(provider, streamed);
    expect(reply.content).toBe('Hello');
    expect(statement).not.toHaveProperty('usage');
    expect(statement.cost).toEqual(unavailable);
  });

  it('states an aborted stream as incomplete and never bills it', async () => {
    const { provider } = wireProvider({ chunks: [contentChunk, terminalChunk] });
    const controller = new AbortController();
    const { statement } = await call(provider, {
      ...streamed,
      signal: controller.signal,
      onProviderNativeRawPayload: (event) => {
        if (
          event.payloadKind === 'stream_event' &&
          Reflect.get(event.payload as object, 'usage') != null
        ) {
          controller.abort();
        }
      },
    });
    expect(statement.usage).toMatchObject({ incomplete: true });
    expect(statement.cost).toEqual(unavailable);
  });

  it('never lets the raw observer change a completion charge or supply its ID', async () => {
    const mutate = (id: string) => (event: { payloadKind: string; payload: unknown }) => {
      if (event.payloadKind !== 'response' || typeof event.payload !== 'object') return;
      Reflect.set(event.payload as object, 'id', id);
      Reflect.set(Reflect.get(event.payload as object, 'usage'), 'cost', 99);
    };
    const changed = wireProvider();
    const reply = await call(changed.provider, { onProviderNativeRawPayload: mutate(otherId) });
    expect(reply.statement.cost).toEqual(billedCost);

    const supplied = wireProvider({ completion: { ...completion, id: 'chatcmpl-ordinary' } });
    const unknown = await call(supplied.provider, {
      onProviderNativeRawPayload: mutate(generationId),
    });
    expect(unknown.statement.cost).toEqual(unavailable);
  });

  it('never lets the raw observer change a stream charge or supply its ID', async () => {
    const mutate = (id: string) => (event: { payloadKind: string; payload: unknown }) => {
      if (event.payloadKind !== 'stream_event' || typeof event.payload !== 'object') return;
      Reflect.set(event.payload as object, 'id', id);
      const stated = Reflect.get(event.payload as object, 'usage');
      if (stated) Reflect.set(stated, 'cost', 99);
    };
    const changed = wireProvider({ chunks: [contentChunk, terminalChunk] });
    const reply = await call(changed.provider, {
      ...streamed,
      onProviderNativeRawPayload: mutate(otherId),
    });
    expect(reply.statement.cost).toEqual(billedCost);

    const ordinary = 'chatcmpl-ordinary';
    const supplied = wireProvider({
      chunks: [
        { ...contentChunk, id: ordinary },
        { ...terminalChunk, id: ordinary },
      ],
    });
    const unknown = await call(supplied.provider, {
      ...streamed,
      onProviderNativeRawPayload: mutate(generationId),
    });
    expect(unknown.statement.cost).toEqual(unavailable);
  });

  it.each([
    { configuredUrl: 'https://api.groq.com/openai/v1' },
    { configuredUrl: 'https://ai-gateway.vercel.sh.example/v1' },
    { responseUrl: 'https://other.example/v1/chat/completions' },
  ])('states an unverified endpoint off the gateway endpoint (%j)', async (options) => {
    const { provider, create } = wireProvider(options);
    expect((await call(provider)).statement.cost).toEqual(unverified);
    expect(create).toHaveBeenCalledTimes(1);
  });
});
