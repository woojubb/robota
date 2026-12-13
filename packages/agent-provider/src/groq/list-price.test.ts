import { createUserMessage, verifiedProviderCallUsage } from '@robota-sdk/agent-core';
import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';

import { GroqProvider } from './provider';

import type { TOpenAICompatibleExtraBody } from '../openai-compatible/index';

const groqBaseUrl = 'https://api.groq.com/openai/v1';
const model = 'openai/gpt-oss-20b';
const messages = [createUserMessage('Hello')];
const promptTokens = 1_000;
const completionTokens = 420;
const cachedTokens = 600;
const usage = {
  prompt_tokens: promptTokens,
  completion_tokens: completionTokens,
  total_tokens: promptTokens + completionTokens,
  prompt_tokens_details: { cached_tokens: cachedTokens },
};
// Core rounds a call's estimate up to a whole micro-USD once: 273.2 becomes 274.
const listPriceUsd = 0.000274;

interface IProviderFixtureOptions {
  baseUrl?: string;
  responseUrl?: string;
  requestedModel?: string;
  extraBody?: TOpenAICompatibleExtraBody;
  response?: Record<string, unknown>;
  message?: Record<string, unknown>;
  tail?: Record<string, unknown>[];
  responseUsage?: unknown;
  streamUsage?: 'standard' | 'native';
}

function createProvider(options: IProviderFixtureOptions = {}) {
  const responseUsage = Object.hasOwn(options, 'responseUsage') ? options.responseUsage : usage;
  const fixture = { model, id: 'chatcmpl_synthetic', created: 0, ...options.response };
  const completion = {
    ...fixture,
    object: 'chat.completion',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: 'Hello', ...options.message },
        finish_reason: 'stop',
      },
    ],
    usage: responseUsage,
  };
  const chunk = {
    ...fixture,
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: null }],
    usage: null,
  };
  const terminal =
    options.streamUsage === 'native'
      ? {
          ...chunk,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          x_groq: { id: 'req_synthetic', usage: responseUsage },
        }
      : { ...chunk, choices: [], usage: responseUsage };
  const requests: unknown[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const body: unknown = JSON.parse(String(init?.body));
    requests.push(body);
    const streaming =
      typeof body === 'object' && body !== null && 'stream' in body && body.stream === true;
    const response = streaming
      ? new Response(
          [chunk, terminal, ...(options.tail ?? [])]
            .map((event) => `data: ${JSON.stringify(event)}\n\n`)
            .join('') + 'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        )
      : Response.json(completion);
    Object.defineProperty(response, 'url', { value: options.responseUrl ?? String(url) });
    return response;
  };
  const client = new OpenAI({
    apiKey: 'synthetic',
    baseURL: options.baseUrl ?? groqBaseUrl,
    fetch,
    maxRetries: 0,
  });
  const provider = new GroqProvider({
    client,
    defaultModel: options.requestedModel ?? model,
    extraBody: options.extraBody,
  });
  return { provider, requests };
}

describe('Groq on-demand Chat Completions list price', () => {
  it('estimates the exact model from cached and uncached input and output', async () => {
    const { provider, requests } = createProvider({ extraBody: { service_tier: 'on_demand' } });
    const reply = await provider.chat(messages);
    expect(requests).toEqual([expect.objectContaining({ model, service_tier: 'on_demand' })]);
    const settled = verifiedProviderCallUsage(reply);
    expect(settled).toMatchObject({
      provenance: 'complete',
      promptTokens,
      completionTokens,
      cacheReadTokens: cachedTokens,
    });
    expect(settled.estimatedCostUsd).toBeCloseTo(listPriceUsd, 12);
    expect(settled).not.toHaveProperty('billedCostUsd');
    expect(verifiedProviderCallUsage(structuredClone(reply))).not.toHaveProperty(
      'estimatedCostUsd',
    );
  });

  it('estimates uncached calls with an explicitly reported zero cache count', async () => {
    const { provider } = createProvider({
      responseUsage: { ...usage, prompt_tokens_details: { cached_tokens: 0 } },
    });
    expect(verifiedProviderCallUsage(await provider.chat(messages)).estimatedCostUsd).toBeCloseTo(
      0.000322,
      12,
    );
  });

  it('estimates ordinary local function calls with the model token rates', async () => {
    const { provider, requests } = createProvider();
    const reply = await provider.chat(messages, {
      tools: [
        {
          name: 'read_note',
          description: 'Read a note',
          parameters: { type: 'object', properties: {} },
        },
      ],
    });
    expect(requests).toEqual([
      expect.objectContaining({ tools: [expect.objectContaining({ type: 'function' })] }),
    ]);
    expect(verifiedProviderCallUsage(reply).estimatedCostUsd).toBeCloseTo(listPriceUsd, 12);
  });

  const unpricedRoutesAndUsage: IProviderFixtureOptions[] = [
    { baseUrl: 'https://compatible.example/openai/v1' },
    { baseUrl: 'http://api.groq.com/openai/v1' },
    { responseUrl: 'https://compatible.example/openai/v1/chat/completions' },
    { responseUrl: `${groqBaseUrl}/chat/completions?variant=other` },
    { response: { model: 'other/model' } },
    { requestedModel: 'other/model' },
    { response: { service_tier: 'performance' } },
    { extraBody: { service_tier: 'auto' } },
    { extraBody: { service_tier: null } },
    { extraBody: { compound_custom: {} } },
    { message: { executed_tools: [{ type: 'search' }] } },
    { responseUsage: { ...usage, prompt_tokens_details: undefined } },
    { responseUsage: { ...usage, prompt_tokens_details: { cached_tokens: '600' } } },
  ];
  it.each(unpricedRoutesAndUsage)(
    'keeps the shared slug unpriced for unverified route or usage (%j)',
    async (options) => {
      const { provider } = createProvider(options);
      expect(verifiedProviderCallUsage(await provider.chat(messages))).toMatchObject({
        estimatedCostUsd: null,
      });
    },
  );

  it('leaves another model of the same provider unknown and still counts its usage', async () => {
    const other = { model: 'other/model' };
    const nested = createProvider({
      response: other,
      streamUsage: 'native',
      requestedModel: 'other/model',
    });
    const counted = {
      provenance: 'complete',
      promptTokens,
      completionTokens,
      cacheReadTokens: cachedTokens,
    };

    expect(verifiedProviderCallUsage(await nested.provider.chat(messages))).toMatchObject({
      ...counted,
      estimatedCostUsd: null,
    });
    const streamed = await nested.provider.chat(messages, { onTextDelta: () => undefined });
    expect(verifiedProviderCallUsage(streamed)).toMatchObject({
      ...counted,
      estimatedCostUsd: null,
    });
    for await (const chunk of nested.provider.chatStream(messages)) {
      expect(verifiedProviderCallUsage(chunk).estimatedCostUsd).not.toBeTypeOf('number');
    }
  });

  it('reports usage whose cached tokens exceed the prompt as partial, so nothing can price it', async () => {
    const { provider } = createProvider({
      responseUsage: { ...usage, prompt_tokens_details: { cached_tokens: promptTokens + 1 } },
    });
    expect(verifiedProviderCallUsage(await provider.chat(messages))).toEqual({
      provenance: 'partial',
    });
  });

  it.each(['standard', 'native'] as const)(
    'settles the %s terminal usage in streamed chat and the iterator',
    async (streamUsage) => {
      const duplicate =
        streamUsage === 'native'
          ? {
              model,
              choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              x_groq: { id: 'req_synthetic', usage },
            }
          : { model, choices: [], usage };
      const { provider } = createProvider({ streamUsage, tail: [duplicate] });
      const deltas: string[] = [];
      const rawFrames: unknown[] = [];
      const reply = await provider.chat(messages, {
        onTextDelta: (delta) => {
          deltas.push(delta);
        },
        onProviderNativeRawPayload: ({ payloadKind, payload }) => {
          if (payloadKind === 'stream_event') rawFrames.push(payload);
        },
      });
      expect(deltas).toEqual(['Hello']);
      if (streamUsage === 'native')
        expect(rawFrames[1]).toMatchObject({ usage: null, x_groq: { usage } });
      expect(verifiedProviderCallUsage(reply)).toMatchObject({ cacheReadTokens: cachedTokens });
      expect(verifiedProviderCallUsage(reply).estimatedCostUsd).toBeCloseTo(listPriceUsd, 12);

      const estimates: number[] = [];
      for await (const message of provider.chatStream(messages)) {
        const estimate = verifiedProviderCallUsage(message).estimatedCostUsd;
        if (typeof estimate === 'number') estimates.push(estimate);
      }
      expect(estimates).toHaveLength(1);
      expect(estimates[0]).toBeCloseTo(listPriceUsd, 12);
    },
  );

  it.each([null, 'stop'])(
    'preserves text after a usage frame without pricing the extended response (%j)',
    async (finishReason) => {
      const { provider } = createProvider({
        streamUsage: 'native',
        tail: [
          {
            model,
            choices: [{ index: 0, delta: { content: ' again' }, finish_reason: finishReason }],
          },
        ],
      });
      const reply = await provider.chat(messages, { onTextDelta: () => undefined });
      expect(reply.content).toBe('Hello again');
      expect(verifiedProviderCallUsage(reply).estimatedCostUsd).toBeNull();

      let streamedText = '';
      for await (const chunk of provider.chatStream(messages)) {
        streamedText += chunk.content;
        expect(verifiedProviderCallUsage(chunk).estimatedCostUsd).not.toBeTypeOf('number');
      }
      expect(streamedText).toBe('Hello again');
    },
  );

  it('does not price a response with a late tool delta even when it repeats the usage', async () => {
    const lateTool = {
      index: 0,
      type: 'function',
      id: 'call_read_note',
      function: { name: 'read_note', arguments: '{}' },
    };
    const { provider } = createProvider({
      streamUsage: 'native',
      tail: [
        {
          model,
          choices: [{ index: 0, delta: { tool_calls: [lateTool] }, finish_reason: 'tool_calls' }],
          usage,
        },
      ],
    });
    const reply = await provider.chat(messages, { onTextDelta: () => undefined });
    expect(reply).toMatchObject({ toolCalls: [{ id: lateTool.id, function: lateTool.function }] });
    expect(verifiedProviderCallUsage(reply).estimatedCostUsd).toBeNull();

    const streamed = [];
    for await (const chunk of provider.chatStream(messages)) {
      streamed.push(chunk);
      expect(verifiedProviderCallUsage(chunk).estimatedCostUsd).not.toBeTypeOf('number');
    }
    expect(streamed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ toolCalls: [expect.objectContaining({ id: lateTool.id })] }),
      ]),
    );
  });

  it.each([
    { model, choices: [], usage: { ...usage, prompt_tokens_details: { cached_tokens: 0 } } },
    { model, choices: [], x_groq: { error: 'failed' } },
    { model, choices: [], service_tier: 'flex' },
  ])(
    'does not settle a stream with contradictory terminal evidence (%j)',
    async (contradiction) => {
      const { provider } = createProvider({ streamUsage: 'native', tail: [contradiction] });
      const reply = await provider.chat(messages, { onTextDelta: () => undefined });
      expect(verifiedProviderCallUsage(reply)).toMatchObject({ estimatedCostUsd: null });
      for await (const chunk of provider.chatStream(messages)) {
        expect(verifiedProviderCallUsage(chunk).estimatedCostUsd).not.toBeTypeOf('number');
      }
    },
  );
});
