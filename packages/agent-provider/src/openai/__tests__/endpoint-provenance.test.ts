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

import {
  LocalExecutor,
  createUserMessage,
  verifiedProviderCallUsage,
} from '@robota-sdk/agent-core';
import OpenAI from 'openai';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OPENAI_MODEL_EFFORT_TABLE } from '../model-effort-table';
import { OpenAIProvider } from '../provider';

import type { IAIProvider, TUniversalMessage } from '@robota-sdk/agent-core';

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
    expect(new OpenAIProvider({ apiKey: 'test-key' }).effortTable()).toBe(
      OPENAI_MODEL_EFFORT_TABLE,
    );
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

async function lastStreamed(provider: OpenAIProvider): Promise<TUniversalMessage> {
  let last: TUniversalMessage | undefined;
  for await (const reply of provider.chatStream(messages)) last = reply;
  if (last === undefined) throw new Error('the stream produced no reply');
  return last;
}

describe('OpenAI cost off its own endpoint', () => {
  it.each(SURFACES)(
    'states unknown cost for another base URL (%s), completed and streamed',
    async (surface) => {
      const { client } = wireClient(GATEWAY_URL);
      const provider = new OpenAIProvider({ client, apiSurface: surface, defaultModel: model });
      for (const reply of [await provider.chat(messages), await lastStreamed(provider)]) {
        expect(verifiedProviderCallUsage(reply)).toMatchObject({ estimatedCostUsd: null });
      }
    },
  );

  it.each(SURFACES)(
    "states nothing on OpenAI's endpoint (%s), completed and streamed",
    async (surface) => {
      const { client } = wireClient(OPENAI_URL);
      const provider = new OpenAIProvider({ client, apiSurface: surface, defaultModel: model });
      for (const reply of [await provider.chat(messages), await lastStreamed(provider)]) {
        expect(verifiedProviderCallUsage(reply).estimatedCostUsd).toBeUndefined();
      }
    },
  );

  it.each(SERVICE_URLS)(
    'is a plain protocol client at %s: one request, no billed charge',
    async (url) => {
      const { client, requests } = wireClient(url);
      const provider = new OpenAIProvider({ client, defaultModel: model });
      const settled = verifiedProviderCallUsage(await provider.chat(messages));
      expect(requests).toHaveLength(1);
      expect(settled).toMatchObject({ estimatedCostUsd: null });
      expect(settled.billedCostUsd ?? null).toBeNull();
    },
  );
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
