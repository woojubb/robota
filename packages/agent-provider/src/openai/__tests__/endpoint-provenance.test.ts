/**
 * The advertised gateway configuration must not report enforcement it has not
 * got.
 *
 * `llms.txt` and `types.ts` advertise `baseURL` for OpenAI-compatible gateways. Setting it also
 * switches the API surface to `chat-completions` (`resolveApiSurface`), so it is precisely the
 * configuration where whatever is on the far end is least likely to honour a structured-output
 * parameter — and the runtime claimed early enforcement on it anyway.
 *
 * This provider declares no capability table by choice; nobody has verified one, and inventing one
 * would be a fabricated claim. It can still answer this question, which is why the endpoint signal is
 * a separate member rather than a field on the table.
 */

import { LocalExecutor, createUserMessage } from '@robota-sdk/agent-core';
import OpenAI from 'openai';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OPENAI_TABLES } from '../models';
import { OpenAIProvider } from '../provider';

import type {
  IAIProvider,
  IProviderCallStatement,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

describe('OpenAI endpoint provenance', () => {
  it('reports the vendor endpoint when no baseURL is configured', () => {
    const provider = new OpenAIProvider({ apiKey: 'test-key' });
    expect(provider.endpointIsVendorDefault()).toBe(true);
  });

  it('reports a gateway when baseURL is configured', () => {
    const provider = new OpenAIProvider({ apiKey: 'test-key', baseURL: 'https://gateway.test/v1' });
    expect(provider.endpointIsVendorDefault()).toBe(false);
  });

  it('still declares no capability table, so the signal cannot depend on one', () => {
    // If the endpoint signal had been a field on the table, this provider could only report its
    // endpoint by first inventing capability claims nobody verified. Read through `IAIProvider`
    // rather than the class: `capabilityTable` is optional on the contract, and the point is that
    // this provider leaves it unimplemented while still answering the endpoint question.
    const provider: IAIProvider = new OpenAIProvider({
      apiKey: 'test-key',
      baseURL: 'https://gateway.test/v1',
    });
    expect(provider.capabilityTable).toBeUndefined();
    expect(provider.endpointIsVendorDefault?.()).toBe(false);
  });
});

describe('OpenAI native effort endpoint', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('offers the verified table on the SDK default endpoint for Responses only', () => {
    vi.stubEnv('OPENAI_BASE_URL', undefined);
    expect(new OpenAIProvider({ apiKey: 'test-key' }).effortTable()).toBe(OPENAI_TABLES.effort);
    const chatCompletions = new OpenAIProvider({
      apiKey: 'test-key',
      apiSurface: 'chat-completions',
    });
    expect(chatCompletions.effortTable()).toBeUndefined();
  });

  it('omits effort when the SDK reads a gateway from the environment', () => {
    vi.stubEnv('OPENAI_BASE_URL', 'https://gateway.test/v1');
    expect(new OpenAIProvider({ apiKey: 'test-key' }).effortTable()).toBeUndefined();
  });

  it('omits effort for an injected gateway client even on Responses', () => {
    const client = new OpenAI({ apiKey: 'test-key', baseURL: 'https://gateway.test/v1' });
    expect(new OpenAIProvider({ client, apiSurface: 'responses' }).effortTable()).toBeUndefined();
  });
});

const OPENAI_URL = 'https://api.openai.com/v1';
const GATEWAY_URL = 'https://gateway.test/v1';
// The three services that have providers of their own: the openai provider is a plain client there.
const SERVICE_URLS = [
  'https://openrouter.ai/api/v1',
  'https://api.groq.com/openai/v1',
  'https://ai-gateway.vercel.sh/v1',
];
const messages = [createUserMessage('Hello')];
// A model OpenAI's price table registers, so a cost would be computable if the rule allowed it.
const model = 'gpt-4o';
const chatUsage = { prompt_tokens: 1000, completion_tokens: 400, total_tokens: 1400 };
const responsesUsage = { input_tokens: 1000, output_tokens: 400, total_tokens: 1400 };

function sse(events: readonly unknown[]): Response {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}

function wireClient(baseURL: string): { client: OpenAI; requests: string[] } {
  const requests: string[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    requests.push(String(url));
    const streaming = (JSON.parse(String(init?.body)) as { stream?: boolean }).stream === true;
    if (String(url).endsWith('/responses')) {
      const response = {
        id: 'resp-1',
        model,
        status: 'completed',
        output_text: 'Hello',
        output: [
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Hello', annotations: [] }],
          },
        ],
        usage: responsesUsage,
      };
      return streaming
        ? sse([
            { type: 'response.output_text.delta', delta: 'Hello' },
            { type: 'response.completed', response },
          ])
        : Response.json(response);
    }
    const base = { id: 'chatcmpl-1', model, created: 0 };
    return streaming
      ? sse([
          {
            ...base,
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: 'stop' }],
            usage: null,
          },
          { ...base, object: 'chat.completion.chunk', choices: [], usage: chatUsage },
        ])
      : Response.json({
          ...base,
          object: 'chat.completion',
          choices: [
            { index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' },
          ],
          usage: chatUsage,
        });
  };
  return { client: new OpenAI({ apiKey: 'test-key', baseURL, fetch, maxRetries: 0 }), requests };
}

type TSurface = 'responses' | 'chat-completions';
const SURFACES: readonly TSurface[] = ['responses', 'chat-completions'];
const WIRE_USAGE = { promptTokens: 1000, completionTokens: 400, totalTokens: 1400 };
// gpt-4o lists 2.5 USD per million input tokens and 10 USD per million output tokens; a rate in
// USD per million tokens is one micro-USD per token: 1000 * 2.5 + 400 * 10.
const GPT_4O_MICRO_USD = 6500;

/** One completed call and one streamed call on the provider, with every statement each stated. */
async function statementsOf(provider: OpenAIProvider): Promise<{
  chat: IProviderCallStatement[];
  stream: IProviderCallStatement[];
}> {
  const chat: IProviderCallStatement[] = [];
  const reply = await provider.chat(messages, { onSettlement: (s) => chat.push(s) });
  expectNoUsage(reply);
  const stream: IProviderCallStatement[] = [];
  for await (const frame of provider.chatStream(messages, {
    onSettlement: (s) => stream.push(s),
  })) {
    expectNoUsage(frame);
  }
  return { chat, stream };
}

function expectNoUsage(reply: TUniversalMessage): void {
  for (const key of ['usage', 'usageProvenance', 'providerRequestId', 'totalTokens']) {
    expect(reply).not.toHaveProperty(key);
    expect(reply.metadata ?? {}).not.toHaveProperty(key);
  }
}

describe('OpenAI cost off its own endpoint', () => {
  it.each(SURFACES)(
    'states an unverified endpoint for another base URL (%s), completed and streamed',
    async (surface) => {
      const { client } = wireClient(GATEWAY_URL);
      const provider = new OpenAIProvider({ client, apiSurface: surface, defaultModel: model });
      const { chat, stream } = await statementsOf(provider);
      for (const states of [chat, stream]) {
        expect(states).toEqual([
          {
            usage: WIRE_USAGE,
            cost: { status: 'unknown', reason: 'unverified-endpoint' },
          },
        ]);
      }
    },
  );

  it.each(SURFACES)(
    "states an estimated cost from the table on OpenAI's endpoint (%s), completed and streamed",
    async (surface) => {
      const { client } = wireClient(OPENAI_URL);
      const provider = new OpenAIProvider({ client, apiSurface: surface, defaultModel: model });
      const { chat, stream } = await statementsOf(provider);
      for (const states of [chat, stream]) {
        expect(states).toEqual([
          {
            usage: WIRE_USAGE,
            cost: { status: 'estimated', amountMicroUsd: GPT_4O_MICRO_USD },
          },
        ]);
      }
    },
  );

  it.each(SERVICE_URLS)(
    'is a plain protocol client at %s: one request, an unverified endpoint',
    async (url) => {
      const { client, requests } = wireClient(url);
      const provider = new OpenAIProvider({ client, defaultModel: model });
      const states: IProviderCallStatement[] = [];
      await provider.chat(messages, { onSettlement: (s) => states.push(s) });
      expect(requests).toHaveLength(1);
      expect(states).toHaveLength(1);
      expect(states[0]?.cost).toEqual({ status: 'unknown', reason: 'unverified-endpoint' });
    },
  );

  it('flags a Responses stream that ended before its terminal event as incomplete', async () => {
    const fetch: typeof globalThis.fetch = async () =>
      sse([{ type: 'response.output_text.delta', delta: 'cut off' }]);
    const client = new OpenAI({ apiKey: 'test-key', baseURL: OPENAI_URL, fetch, maxRetries: 0 });
    const provider = new OpenAIProvider({ client, apiSurface: 'responses', defaultModel: model });
    const states: IProviderCallStatement[] = [];
    for await (const frame of provider.chatStream(messages, {
      onSettlement: (s) => states.push(s),
    })) {
      expectNoUsage(frame);
    }
    expect(states).toEqual([
      { usage: { incomplete: true }, cost: { status: 'unknown', reason: 'usage-incomplete' } },
    ]);
  });
});

describe('OpenAI cost behind the SDK base-URL environment variable', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  function stubTransport(): string[] {
    const requests: string[] = [];
    const fetch: typeof globalThis.fetch = async (url) => {
      requests.push(String(url));
      return Response.json({
        id: 'resp-1',
        model,
        status: 'completed',
        output_text: 'Hello',
        output: [],
        usage: { input_tokens: 1000, output_tokens: 400, total_tokens: 1400 },
      });
    };
    vi.stubGlobal('fetch', fetch);
    return requests;
  }

  it('states an unverified endpoint for a vendor model reached through OPENAI_BASE_URL', async () => {
    vi.stubEnv('OPENAI_BASE_URL', GATEWAY_URL);
    const requests = stubTransport();
    const provider = new OpenAIProvider({ apiKey: 'test-key', defaultModel: model });
    const states: IProviderCallStatement[] = [];
    await provider.chat(messages, { onSettlement: (s) => states.push(s) });
    expect(requests).toEqual([`${GATEWAY_URL}/responses`]);
    expect(states).toEqual([
      { usage: WIRE_USAGE, cost: { status: 'unknown', reason: 'unverified-endpoint' } },
    ]);
  });

  it("states an estimated cost for the same model on OpenAI's own origin", async () => {
    vi.stubEnv('OPENAI_BASE_URL', undefined);
    const requests = stubTransport();
    const provider = new OpenAIProvider({ apiKey: 'test-key', defaultModel: model });
    const states: IProviderCallStatement[] = [];
    await provider.chat(messages, { onSettlement: (s) => states.push(s) });
    expect(requests).toEqual([`${OPENAI_URL}/responses`]);
    expect(states).toEqual([
      {
        usage: WIRE_USAGE,
        cost: { status: 'estimated', amountMicroUsd: GPT_4O_MICRO_USD },
      },
    ]);
  });
});

describe('OpenAI endpoint condition', () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is true for OpenAI's URL and false for an injected client on another URL", () => {
    expect(
      new OpenAIProvider({ client: wireClient(OPENAI_URL).client }).endpointIsVendorDefault(),
    ).toBe(true);
    expect(
      new OpenAIProvider({ client: wireClient(GATEWAY_URL).client }).endpointIsVendorDefault(),
    ).toBe(false);
  });

  it('is false behind an executor', () => {
    const executor = new LocalExecutor();
    expect(new OpenAIProvider({ executor }).endpointIsVendorDefault()).toBe(false);
  });

  it('follows the environment base URL the SDK applied', () => {
    vi.stubEnv('OPENAI_BASE_URL', GATEWAY_URL);
    expect(new OpenAIProvider({ apiKey: 'test-key' }).endpointIsVendorDefault()).toBe(false);
  });
});
