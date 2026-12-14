import { createUserMessage } from '@robota-sdk/agent-core';
import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';

import { GroqProvider } from './provider';

import type { TOpenAICompatibleExtraBody } from '../openai-compatible/index';
import type { IChatOptions, IProviderCallStatement } from '@robota-sdk/agent-core';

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
const listPriceMicroUsd = 274;
const estimated = (amountMicroUsd: number) => ({ status: 'estimated', amountMicroUsd });
const unverifiedEndpoint = { status: 'unknown', reason: 'unverified-endpoint' };
const noRate = { status: 'unknown', reason: 'no-rate' };
const rawUsage = {
  promptTokens,
  completionTokens,
  totalTokens: promptTokens + completionTokens,
  cacheReadTokens: cachedTokens,
};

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

type TProvider = ReturnType<typeof createProvider>['provider'];

/** The one statement of a call; the reply of a call carries no usage. */
async function chatStatement(
  provider: TProvider,
  options: IChatOptions = {},
): Promise<IProviderCallStatement> {
  const states: IProviderCallStatement[] = [];
  const reply = await provider.chat(messages, { ...options, onSettlement: (s) => states.push(s) });
  expect(reply).not.toHaveProperty('usage');
  expect(states).toHaveLength(1);
  return states[0]!;
}

async function streamStatement(provider: TProvider): Promise<IProviderCallStatement> {
  const states: IProviderCallStatement[] = [];
  for await (const chunk of provider.chatStream(messages, {
    onSettlement: (s) => states.push(s),
  })) {
    expect(chunk).not.toHaveProperty('usage');
  }
  expect(states).toHaveLength(1);
  return states[0]!;
}

describe('Groq on-demand Chat Completions list price', () => {
  it('estimates the exact model from cached and uncached input and output', async () => {
    const { provider, requests } = createProvider({ extraBody: { service_tier: 'on_demand' } });
    const statement = await chatStatement(provider);
    expect(requests).toEqual([expect.objectContaining({ model, service_tier: 'on_demand' })]);
    expect(statement.usage).toEqual(rawUsage);
    expect(statement.cost).toEqual(estimated(listPriceMicroUsd));
  });

  it('estimates uncached calls with an explicitly reported zero cache count', async () => {
    const { provider } = createProvider({
      responseUsage: { ...usage, prompt_tokens_details: { cached_tokens: 0 } },
    });
    expect((await chatStatement(provider)).cost).toEqual(estimated(322));
  });

  it('estimates ordinary local function calls with the model token rates', async () => {
    const { provider, requests } = createProvider();
    const statement = await chatStatement(provider, {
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
    expect(statement.cost).toEqual(estimated(listPriceMicroUsd));
  });

  const unverifiedRoutes: IProviderFixtureOptions[] = [
    { baseUrl: 'https://compatible.example/openai/v1' },
    { baseUrl: 'http://api.groq.com/openai/v1' },
    { responseUrl: 'https://compatible.example/openai/v1/chat/completions' },
    { responseUrl: `${groqBaseUrl}/chat/completions?variant=other` },
  ];
  it.each(unverifiedRoutes)(
    'states an unverified endpoint for a route off Groq (%j)',
    async (options) => {
      const { provider } = createProvider(options);
      const statement = await chatStatement(provider);
      expect(statement.cost).toEqual(unverifiedEndpoint);
      expect(statement.usage).toEqual(rawUsage);
    },
  );

  const unpricedUsage: IProviderFixtureOptions[] = [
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
  it.each(unpricedUsage)(
    'keeps the shared slug unpriced when the request or usage is not plain model tokens (%j)',
    async (options) => {
      const { provider } = createProvider(options);
      expect((await chatStatement(provider)).cost).toEqual(noRate);
    },
  );

  it('leaves another model of the same provider unpriced and still states its usage', async () => {
    const nested = createProvider({
      response: { model: 'other/model' },
      streamUsage: 'native',
      requestedModel: 'other/model',
    });
    const counted = { usage: rawUsage, cost: noRate };

    expect(await chatStatement(nested.provider)).toEqual(counted);
    expect(await chatStatement(nested.provider, { onTextDelta: () => undefined })).toEqual(counted);
    expect(await streamStatement(nested.provider)).toEqual(counted);
  });

  it('states usage whose cached tokens exceed the prompt raw, so nothing prices it', async () => {
    const { provider } = createProvider({
      responseUsage: { ...usage, prompt_tokens_details: { cached_tokens: promptTokens + 1 } },
    });
    const statement = await chatStatement(provider);
    expect(statement.usage).toEqual({ ...rawUsage, cacheReadTokens: promptTokens + 1 });
    expect(statement.cost).toEqual(noRate);
  });

  it.each(['standard', 'native'] as const)(
    'states the %s terminal usage once from streamed chat and once from the iterator',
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
      const statement = await chatStatement(provider, {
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
      expect(statement.usage).toEqual(rawUsage);
      expect(statement.cost).toEqual(estimated(listPriceMicroUsd));

      const streamed = await streamStatement(provider);
      expect(streamed.usage).toEqual(rawUsage);
      expect(streamed.cost).toEqual(estimated(listPriceMicroUsd));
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
      const states: IProviderCallStatement[] = [];
      const reply = await provider.chat(messages, {
        onTextDelta: () => undefined,
        onSettlement: (s) => states.push(s),
      });
      expect(reply.content).toBe('Hello again');
      expect(states.map((s) => s.cost)).toEqual([noRate]);

      let streamedText = '';
      const streamedStates: IProviderCallStatement[] = [];
      for await (const chunk of provider.chatStream(messages, {
        onSettlement: (s) => streamedStates.push(s),
      })) {
        streamedText += chunk.content;
      }
      expect(streamedText).toBe('Hello again');
      expect(streamedStates.map((s) => s.cost)).toEqual([noRate]);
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
    const states: IProviderCallStatement[] = [];
    const reply = await provider.chat(messages, {
      onTextDelta: () => undefined,
      onSettlement: (s) => states.push(s),
    });
    expect(reply).toMatchObject({ toolCalls: [{ id: lateTool.id, function: lateTool.function }] });
    expect(states.map((s) => s.cost)).toEqual([noRate]);

    const streamed = [];
    const streamedStates: IProviderCallStatement[] = [];
    for await (const chunk of provider.chatStream(messages, {
      onSettlement: (s) => streamedStates.push(s),
    })) {
      streamed.push(chunk);
    }
    expect(streamedStates.map((s) => s.cost)).toEqual([noRate]);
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
  ])('does not price a stream with contradictory terminal evidence (%j)', async (contradiction) => {
    const { provider } = createProvider({ streamUsage: 'native', tail: [contradiction] });
    expect((await chatStatement(provider, { onTextDelta: () => undefined })).cost).toEqual(noRate);
    expect((await streamStatement(provider)).cost).toEqual(noRate);
  });
});
