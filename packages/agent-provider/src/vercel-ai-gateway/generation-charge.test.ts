import { createUserMessage, verifiedProviderCallUsage } from '@robota-sdk/agent-core';
import { describe, expect, it, vi } from 'vitest';

import { VercelAIGatewayProvider } from './provider';

import type OpenAI from 'openai';

const baseUrl = 'https://ai-gateway.vercel.sh/v1';
const generationId = 'gen_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const otherId = 'gen_01ARZ3NDEKTSV4RRFFQ69G5FAW';
const model = 'openai/gpt-oss-20b';
const messages = [createUserMessage('Hello')];
const charge = 0.0000038;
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

const billed = (reply: Parameters<typeof verifiedProviderCallUsage>[0]) =>
  verifiedProviderCallUsage(reply).billedCostUsd;

describe('Vercel AI Gateway charges stated in the reply usage', () => {
  it.each([charge, 0])('charges a completion the cost the usage states (%s)', async (cost) => {
    const { provider, create } = wireProvider({
      completion: { ...completion, usage: { ...usage, cost } },
    });
    const reply = await provider.chat(messages);
    expect(reply).toMatchObject({ content: 'Hello', metadata: { providerRequestId: requestId } });
    expect(verifiedProviderCallUsage(reply)).toMatchObject({
      billedCostUsd: cost,
      totalTokens: 5,
      cacheReadTokens: 1,
    });
    expect(verifiedProviderCallUsage(structuredClone(reply))).not.toHaveProperty('billedCostUsd');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('charges a stream on its terminal usage frame and keeps raw observations', async () => {
    const { provider, create } = wireProvider({ chunks: [contentChunk, terminalChunk] });
    const rawResponses: unknown[] = [];
    let text = '';
    const reply = await provider.chat(messages, {
      onTextDelta: (delta) => {
        text += delta;
      },
      onProviderNativeRawPayload: (event) => {
        if (event.payloadKind === 'stream_event') rawResponses.push(event.payload);
      },
    });
    expect(text).toBe('Hello');
    expect(rawResponses).toEqual([contentChunk, terminalChunk]);
    expect(billed(reply)).toBe(charge);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('states exactly one numeric charge when the terminal usage frame repeats', async () => {
    const { provider, create } = wireProvider({
      chunks: [contentChunk, terminalChunk, terminalChunk],
    });
    const streamed = [];
    for await (const chunk of provider.chatStream(messages)) streamed.push(chunk);
    expect(streamed.map((chunk) => chunk.content).join('')).toBe('Hello');
    expect(streamed.map(billed)).toEqual([undefined, null, charge]);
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
  ])('keeps the reply but leaves the cost unknown for $name', async ({ usage: stated }) => {
    const { provider } = wireProvider({ completion: { ...completion, usage: stated } });
    const reply = await provider.chat(messages);
    expect(reply.content).toBe('Hello');
    expect(billed(reply)).not.toBeTypeOf('number');
    const streaming = wireProvider({ chunks: [contentChunk, { ...terminalChunk, usage: stated }] });
    const streamed = await streaming.provider.chat(messages, { onTextDelta: () => undefined });
    expect(billed(streamed)).not.toBeTypeOf('number');
  });

  it.each([
    { ...completion, id: 'chatcmpl-ordinary' },
    { ...completion, model: 'vendor/other' },
  ])('leaves the cost unknown for a completion with a mismatched anchor (%j)', async (response) => {
    const { provider } = wireProvider({ completion: response });
    expect(billed(await provider.chat(messages))).not.toBeTypeOf('number');
  });

  it.each([
    { ...terminalChunk, id: otherId },
    { ...terminalChunk, model: 'vendor/other' },
    { ...terminalChunk, usage: { ...usage, completion_tokens: 4, total_tokens: 6 } },
    { ...terminalChunk, usage: { ...usage, cost: charge * 2 } },
  ])('leaves a stream unbilled when a later frame disagrees (%j)', async (conflict) => {
    const { provider } = wireProvider({ chunks: [contentChunk, terminalChunk, conflict] });
    const reply = await provider.chat(messages, { onTextDelta: () => undefined });
    expect(reply.content).toBe('Hello');
    expect(billed(reply)).toBeNull();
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
    const reply = await provider.chat(messages, { onTextDelta: () => undefined });
    expect(reply).toMatchObject({ content: 'Hello', toolCalls: [toolCall] });
    expect(billed(reply)).toBeNull();
  });

  it('states no charge for a stream without its terminal usage', async () => {
    const { provider } = wireProvider({ chunks: [contentChunk] });
    const reply = await provider.chat(messages, { onTextDelta: () => undefined });
    expect(reply.content).toBe('Hello');
    expect(verifiedProviderCallUsage(reply).provenance).toBe('absent');
    expect(billed(reply)).not.toBeTypeOf('number');
  });

  it('never lets the raw observer change a completion charge or supply its ID', async () => {
    const mutate = (id: string) => (event: { payloadKind: string; payload: unknown }) => {
      if (event.payloadKind !== 'response' || typeof event.payload !== 'object') return;
      Reflect.set(event.payload as object, 'id', id);
      Reflect.set(Reflect.get(event.payload as object, 'usage'), 'cost', 99);
    };
    const changed = wireProvider();
    const reply = await changed.provider.chat(messages, {
      onProviderNativeRawPayload: mutate(otherId),
    });
    expect(billed(reply)).toBe(charge);

    const supplied = wireProvider({ completion: { ...completion, id: 'chatcmpl-ordinary' } });
    const unknown = await supplied.provider.chat(messages, {
      onProviderNativeRawPayload: mutate(generationId),
    });
    expect(billed(unknown)).not.toBeTypeOf('number');
  });

  it('never lets the raw observer change a stream charge or supply its ID', async () => {
    const mutate = (id: string) => (event: { payloadKind: string; payload: unknown }) => {
      if (event.payloadKind !== 'stream_event' || typeof event.payload !== 'object') return;
      Reflect.set(event.payload as object, 'id', id);
      const stated = Reflect.get(event.payload as object, 'usage');
      if (stated) Reflect.set(stated, 'cost', 99);
    };
    const changed = wireProvider({ chunks: [contentChunk, terminalChunk] });
    const reply = await changed.provider.chat(messages, {
      onTextDelta: () => undefined,
      onProviderNativeRawPayload: mutate(otherId),
    });
    expect(billed(reply)).toBe(charge);

    const ordinary = 'chatcmpl-ordinary';
    const supplied = wireProvider({
      chunks: [
        { ...contentChunk, id: ordinary },
        { ...terminalChunk, id: ordinary },
      ],
    });
    const unknown = await supplied.provider.chat(messages, {
      onTextDelta: () => undefined,
      onProviderNativeRawPayload: mutate(generationId),
    });
    expect(billed(unknown)).not.toBeTypeOf('number');
  });

  it.each([
    { configuredUrl: 'https://api.groq.com/openai/v1' },
    { configuredUrl: 'https://ai-gateway.vercel.sh.example/v1' },
    { responseUrl: 'https://other.example/v1/chat/completions' },
  ])('states no charge off the gateway endpoint (%j)', async (options) => {
    const { provider, create } = wireProvider(options);
    expect(billed(await provider.chat(messages))).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
  });
});
