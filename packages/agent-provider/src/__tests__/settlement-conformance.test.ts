/**
 * Every vendor adapter states one call statement per answered request with the same shape: raw
 * usage as the wire gave it, a cost by the vendor's own rule, and a reply that carries none of it.
 * Each vendor is driven through its real client with a stubbed transport, so no network is used.
 */

import Anthropic from '@anthropic-ai/sdk';
import { createUserMessage, readCallUsage } from '@robota-sdk/agent-core';
import OpenAI from 'openai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AnthropicProvider } from '../anthropic/provider';
import { DeepSeekProvider } from '../deepseek/index';
import { GemmaProvider } from '../gemma/provider';
import { GeminiProvider } from '../gemini/provider';
import { GroqProvider } from '../groq/provider';
import { OpenAIProvider } from '../openai/provider';
import { OpenRouterProvider } from '../openrouter/provider';
import { QwenProvider } from '../qwen/index';
import { VercelAIGatewayProvider } from '../vercel-ai-gateway/provider';

import type {
  IAIProvider,
  IProviderCallStatement,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

type TCostRule = 'estimated' | 'no-rate' | 'billed';

interface IVendor {
  name: string;
  model: string;
  /** How the vendor states a cost on its own origin. */
  cost: TCostRule;
  /** Whether the wire carries a total of its own that can disagree with its parts. */
  wireTotal: boolean;
  /** Whether pointing the provider at another base URL changes what it states. */
  redirectable: boolean;
  /** A provider on its own origin (or on `baseURL`) answering from a stubbed transport. */
  build: (total: number, baseURL?: string) => IAIProvider;
}

const GATEWAY_URL = 'https://gateway.example.test/v1';
const USAGE_KEYS = [
  'usage',
  'inputTokens',
  'outputTokens',
  'promptTokens',
  'completionTokens',
  'totalTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'usageProvenance',
  'providerRequestId',
];
const GEN_ID = 'gen_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const messages = [createUserMessage('hello')];

function sseOf(events: readonly unknown[], done = false): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
  return new Response(done ? `${body}data: [DONE]\n\n` : body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function isStreaming(init: RequestInit | undefined): boolean {
  return (JSON.parse(String(init?.body)) as { stream?: boolean }).stream === true;
}

/** A real OpenAI client whose transport answers with `answer`; the response URL is the request URL. */
function openAIClient(
  baseURL: string,
  answer: (streaming: boolean, url: string) => Response,
): OpenAI {
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const response = answer(isStreaming(init), String(url));
    Object.defineProperty(response, 'url', { value: String(url) });
    return response;
  };
  return new OpenAI({ apiKey: 'test-key', baseURL, fetch, maxRetries: 0 });
}

/** A Chat Completions wire: one text chunk, then a usage-only chunk. */
function chatCompletions(
  id: string,
  model: string,
  total: number,
  extraUsage: Record<string, unknown> = {},
): (streaming: boolean) => Response {
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: total, ...extraUsage };
  const base = { id, model, created: 0 };
  return (streaming) =>
    streaming
      ? sseOf(
          [
            {
              ...base,
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: 'stop' }],
              usage: null,
            },
            { ...base, object: 'chat.completion.chunk', choices: [], usage },
          ],
          true,
        )
      : Response.json({
          ...base,
          object: 'chat.completion',
          choices: [
            { index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' },
          ],
          usage,
        });
}

function responsesWire(model: string, total: number): (streaming: boolean) => Response {
  const response = {
    id: 'resp-1',
    model,
    status: 'completed',
    output_text: 'hi',
    output: [
      {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'hi', annotations: [] }],
      },
    ],
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: total },
  };
  return (streaming) =>
    streaming
      ? sseOf([
          { type: 'response.output_text.delta', delta: 'hi' },
          { type: 'response.completed', response },
        ])
      : Response.json(response);
}

/** The Anthropic wire; `cutOff` drops the usage end event of a stream. */
function anthropicWire(cutOff = false): (streaming: boolean) => Response {
  const model = 'claude-sonnet-4-6';
  const usage = { input_tokens: 10, output_tokens: 5 };
  const frames: Array<[string, unknown]> = [
    [
      'message_start',
      {
        type: 'message_start',
        message: {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          usage: { input_tokens: 10, output_tokens: 1 },
        },
      },
    ],
    [
      'content_block_start',
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ],
    [
      'content_block_delta',
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } },
    ],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    [
      'message_delta',
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
    ],
    ['message_stop', { type: 'message_stop' }],
  ];
  const sent = cutOff ? frames.slice(0, 4) : frames;
  const headers = { 'request-id': 'req_wire_1' };
  return (streaming) =>
    streaming
      ? new Response(
          sent.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(''),
          {
            status: 200,
            headers: { ...headers, 'content-type': 'text/event-stream' },
          },
        )
      : Response.json(
          {
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model,
            content: [{ type: 'text', text: 'hi' }],
            stop_reason: 'end_turn',
            usage,
          },
          { headers },
        );
}

function anthropicOn(baseURL: string, wire: (streaming: boolean) => Response): AnthropicProvider {
  const fetch = (async (_url: unknown, init?: RequestInit) =>
    wire(isStreaming(init))) as unknown as typeof globalThis.fetch;
  return new AnthropicProvider({
    client: new Anthropic({ apiKey: 'test-key', baseURL, fetch, maxRetries: 0 }),
  });
}

function geminiOn(total: number, baseURL?: string): GeminiProvider {
  const body = JSON.stringify({
    responseId: 'resp_wire_1',
    candidates: [{ content: { role: 'model', parts: [{ text: 'hi' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: total },
  });
  vi.stubGlobal('fetch', async (url: string | URL): Promise<Response> =>
    String(url).includes('streamGenerateContent')
      ? new Response(`data: ${body}\n\n`, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      : new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
  );
  if (baseURL !== undefined) vi.stubEnv('GOOGLE_GEMINI_BASE_URL', baseURL);
  return new GeminiProvider({ apiKey: 'test-key' });
}

const GEN_USAGE = { cost: 0.0003, is_byok: false };

const VENDORS: IVendor[] = [
  {
    name: 'anthropic',
    model: 'claude-sonnet-4-6',
    cost: 'estimated',
    wireTotal: false,
    redirectable: true,
    build: (_total, baseURL = 'https://api.anthropic.com') => anthropicOn(baseURL, anthropicWire()),
  },
  {
    name: 'gemini',
    model: 'gemini-3-flash-preview',
    cost: 'estimated',
    wireTotal: true,
    redirectable: true,
    build: (total, baseURL) => geminiOn(total, baseURL),
  },
  {
    name: 'openai chat-completions',
    model: 'gpt-4o',
    cost: 'estimated',
    wireTotal: true,
    redirectable: true,
    build: (total, baseURL = 'https://api.openai.com/v1') =>
      new OpenAIProvider({
        client: openAIClient(baseURL, chatCompletions('chatcmpl-1', 'gpt-4o', total)),
        apiSurface: 'chat-completions',
      }),
  },
  {
    name: 'openai responses',
    model: 'gpt-4o',
    cost: 'estimated',
    wireTotal: true,
    redirectable: true,
    build: (total, baseURL = 'https://api.openai.com/v1') =>
      new OpenAIProvider({
        client: openAIClient(baseURL, responsesWire('gpt-4o', total)),
        apiSurface: 'responses',
      }),
  },
  {
    name: 'groq',
    model: 'openai/gpt-oss-20b',
    cost: 'estimated',
    wireTotal: true,
    redirectable: true,
    build: (total, baseURL = 'https://api.groq.com/openai/v1') =>
      new GroqProvider({
        client: openAIClient(
          baseURL,
          chatCompletions('chatcmpl-1', 'openai/gpt-oss-20b', total, {
            prompt_tokens_details: { cached_tokens: 0 },
          }),
        ),
      }),
  },
  {
    name: 'qwen',
    model: 'qwen-plus',
    cost: 'no-rate',
    wireTotal: true,
    redirectable: false,
    build: (total) =>
      new QwenProvider({
        client: openAIClient(GATEWAY_URL, chatCompletions('c1', 'qwen-plus', total)),
        defaultModel: 'qwen-plus',
      }),
  },
  {
    name: 'deepseek',
    model: 'deepseek-flash',
    cost: 'no-rate',
    wireTotal: true,
    redirectable: false,
    build: (total) =>
      new DeepSeekProvider({
        client: openAIClient(GATEWAY_URL, chatCompletions('c1', 'deepseek-flash', total)),
        defaultModel: 'deepseek-flash',
      }),
  },
  {
    name: 'gemma',
    model: 'gemma',
    cost: 'no-rate',
    wireTotal: true,
    redirectable: false,
    build: (total) =>
      new GemmaProvider({
        client: openAIClient('http://localhost:1234/v1', chatCompletions('c1', 'gemma', total)),
      }),
  },
  {
    name: 'openrouter',
    model: 'vendor/routed-model',
    cost: 'billed',
    wireTotal: true,
    redirectable: true,
    build: (total, baseURL = 'https://openrouter.ai/api/v1') =>
      new OpenRouterProvider({
        client: openAIClient(
          baseURL,
          chatCompletions('gen_1', 'vendor/routed-model', total, { cost: GEN_USAGE.cost }),
        ),
        defaultModel: 'vendor/routed-model',
      }),
  },
  {
    name: 'vercel-ai-gateway',
    model: 'openai/gpt-oss-20b',
    cost: 'billed',
    wireTotal: true,
    redirectable: true,
    build: (total, baseURL = 'https://ai-gateway.vercel.sh/v1') =>
      new VercelAIGatewayProvider({
        client: openAIClient(
          baseURL,
          chatCompletions(GEN_ID, 'openai/gpt-oss-20b', total, GEN_USAGE),
        ),
        defaultModel: 'openai/gpt-oss-20b',
      }),
  },
];

interface IRun {
  states: IProviderCallStatement[];
  replies: TUniversalMessage[];
}

async function viaChat(provider: IAIProvider, model: string): Promise<IRun> {
  const states: IProviderCallStatement[] = [];
  const reply = await provider.chat(messages, { model, onSettlement: (s) => states.push(s) });
  return { states, replies: [reply] };
}

async function viaStream(provider: IAIProvider, model: string): Promise<IRun> {
  const states: IProviderCallStatement[] = [];
  const replies: TUniversalMessage[] = [];
  if (provider.chatStream === undefined) throw new Error(`${provider.name} does not stream`);
  for await (const frame of provider.chatStream(messages, {
    model,
    onSettlement: (s) => states.push(s),
  })) {
    replies.push(frame);
  }
  return { states, replies };
}

const SURFACES = [
  ['chat', viaChat],
  ['chatStream', viaStream],
] as const;

function expectBare(reply: TUniversalMessage): void {
  for (const key of USAGE_KEYS) {
    expect(reply).not.toHaveProperty(key);
    expect(reply.metadata ?? {}).not.toHaveProperty(key);
  }
}

function only(run: IRun): IProviderCallStatement {
  expect(run.states).toHaveLength(1);
  return run.states[0]!;
}

beforeEach(() => {
  vi.stubEnv('ANTHROPIC_BASE_URL', undefined);
  vi.stubEnv('OPENAI_BASE_URL', undefined);
  vi.stubEnv('GOOGLE_GEMINI_BASE_URL', undefined);
  vi.stubEnv('GOOGLE_VERTEX_BASE_URL', undefined);
  vi.stubEnv('GOOGLE_GENAI_USE_VERTEXAI', undefined);
  vi.stubEnv('GOOGLE_GENAI_USE_ENTERPRISE', undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe.each(VENDORS)('$name call statement', (vendor) => {
  describe.each(SURFACES)('from %s', (_surface, run) => {
    it('states exactly one statement and leaves the reply bare', async () => {
      const { states, replies } = await run(vendor.build(15), vendor.model);
      expect(states).toHaveLength(1);
      expect(replies.length).toBeGreaterThan(0);
      replies.forEach(expectBare);
    });

    it('states a consistent wire as raw counts that read as complete', async () => {
      const statement = only(await run(vendor.build(15), vendor.model));
      expect(statement.usage).toMatchObject({ promptTokens: 10, completionTokens: 5 });
      expect(readCallUsage(statement.usage).provenance).toBe('complete');
    });

    it.runIf(vendor.wireTotal)('states a total that disagrees with its parts raw', async () => {
      const statement = only(await run(vendor.build(99), vendor.model));
      expect(statement.usage?.totalTokens).toBe(99);
      expect(statement.usage).toMatchObject({ promptTokens: 10, completionTokens: 5 });
      expect(readCallUsage(statement.usage).provenance).toBe('partial');
    });

    it('states the cost its vendor rule gives on its own origin', async () => {
      const { cost } = only(await run(vendor.build(15), vendor.model));
      if (vendor.cost === 'no-rate') {
        expect(cost).toEqual({ status: 'unknown', reason: 'no-rate' });
      } else {
        expect(cost).toMatchObject({ status: vendor.cost });
        expect(cost).toHaveProperty('amountMicroUsd');
      }
    });

    it.runIf(vendor.redirectable)('states an unverified endpoint off its own origin', async () => {
      const { cost } = only(await run(vendor.build(15, GATEWAY_URL), vendor.model));
      expect(cost).toEqual({ status: 'unknown', reason: 'unverified-endpoint' });
    });
  });
});

describe('anthropic stream missing its usage end event', () => {
  it('states incomplete usage, which reads as partial', async () => {
    const provider = anthropicOn('https://api.anthropic.com', anthropicWire(true));
    const statement = only(await viaStream(provider, 'claude-sonnet-4-6'));
    expect(statement.usage).toMatchObject({ incomplete: true });
    expect(readCallUsage(statement.usage).provenance).toBe('partial');
  });
});
