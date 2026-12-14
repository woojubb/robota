import { createUserMessage } from '@robota-sdk/agent-core';
import OpenAI from 'openai';
import { describe, expect, it, vi } from 'vitest';

import { OpenAIProvider } from '../openai/index';
import { OpenRouterProvider } from '../openrouter/index';

import type {
  IChatOptions,
  IProviderCallStatement,
  IToolSchema,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

const baseURL = 'https://openrouter.ai/api/v1';

describe('an openai provider pointed at the OpenRouter URL', () => {
  it('sends one request and states no charge, only the usage and an unverified endpoint', async () => {
    const requests = vi.fn();
    const fetch: typeof globalThis.fetch = async (url) => {
      requests(String(url));
      const response = Response.json({
        id: 'gen_1',
        object: 'chat.completion',
        created: 0,
        model: 'vendor/routed-model',
        choices: [
          { index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5, cost: 0.0003 },
      });
      Object.defineProperty(response, 'url', { value: String(url) });
      return response;
    };
    const provider = new OpenAIProvider({
      client: new OpenAI({ apiKey: 'synthetic', baseURL, fetch, maxRetries: 0 }),
      defaultModel: 'vendor/routed-model',
      apiSurface: 'chat-completions',
    });
    const states: IProviderCallStatement[] = [];
    const reply = await provider.chat([createUserMessage('Hello')], {
      onSettlement: (s) => states.push(s),
    });
    expect(reply).not.toHaveProperty('usage');
    expect(requests).toHaveBeenCalledTimes(1);
    expect(states).toEqual([
      {
        usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5 },
        cost: { status: 'unknown', reason: 'unverified-endpoint' },
      },
    ]);
  });
});

const TOOL: IToolSchema = {
  name: 'classify_invoice',
  description: 'Classify an invoice.',
  parameters: {
    type: 'object',
    properties: { category: { type: 'string' }, tags: { type: 'array' } },
    required: ['category'],
  },
};
const SCHEMA = { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] };
const MESSAGES = [
  { id: 'm1', state: 'complete', role: 'system', content: 'be brief', timestamp: new Date(0) },
  { id: 'm2', state: 'complete', role: 'user', content: 'hello', timestamp: new Date(0) },
] as unknown as TUniversalMessage[];

const FIXED_INPUTS: ReadonlyArray<{
  name: string;
  extra?: { extraBody?: Record<string, unknown>; parallelToolCalls?: boolean };
  chat: IChatOptions;
}> = [
  { name: 'a bare call', chat: { model: 'vendor/model' } },
  {
    name: 'temperature and maxTokens',
    chat: { model: 'vendor/model', temperature: 0.5, maxTokens: 32 },
  },
  { name: 'tools with the default choice', chat: { model: 'vendor/model', tools: [TOOL] } },
  {
    name: 'a forced tool choice',
    chat: { model: 'vendor/model', tools: [TOOL], toolChoice: { tool: 'classify_invoice' } },
  },
  {
    name: 'a parallel policy and extra body',
    extra: { parallelToolCalls: false, extraBody: { provider: { order: ['a'] }, seed: 7 } },
    chat: { model: 'vendor/model', temperature: 0.2, tools: [TOOL] },
  },
  {
    name: 'a json_schema format',
    chat: {
      model: 'vendor/model',
      responseFormat: { type: 'json_schema', name: 'report', schema: SCHEMA },
    },
  },
  {
    name: 'a json_object format',
    chat: { model: 'vendor/model', responseFormat: { type: 'json_object' } },
  },
  { name: 'a text format', chat: { model: 'vendor/model', responseFormat: { type: 'text' } } },
];

function recordingClient(): { client: OpenAI; create: ReturnType<typeof vi.fn> } {
  const create = vi.fn().mockResolvedValue({
    id: 'chatcmpl-1',
    object: 'chat.completion',
    created: 1,
    model: 'vendor/model',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
  });
  return { client: { chat: { completions: { create } }, baseURL } as unknown as OpenAI, create };
}

describe('OpenRouterProvider request parity with the openai provider for the same base URL', () => {
  it.each(FIXED_INPUTS)('sends the same body for $name', async ({ extra, chat }) => {
    const sent = recordingClient();
    await new OpenAIProvider({
      client: sent.client,
      apiSurface: 'chat-completions',
      ...extra,
    } as never).chat(MESSAGES, chat);

    const routed = recordingClient();
    await new OpenRouterProvider({ client: routed.client, ...extra } as never).chat(MESSAGES, chat);

    expect(routed.create.mock.calls[0]?.[0]).toEqual(sent.create.mock.calls[0]?.[0]);
  });
});
