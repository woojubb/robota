import { createUserMessage } from '@robota-sdk/agent-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GeminiProvider } from './provider';

import type { IProviderCallStatement, TUniversalMessage } from '@robota-sdk/agent-core';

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

function wireBody(totalTokenCount: number): Record<string, unknown> {
  return {
    responseId: 'resp_wire_1',
    candidates: [{ content: { role: 'model', parts: [{ text: 'hi' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount },
  };
}

function stubWire(totalTokenCount: number): void {
  vi.stubGlobal('fetch', async (url: string | URL): Promise<Response> => {
    const body = JSON.stringify(wireBody(totalTokenCount));
    if (String(url).includes('streamGenerateContent')) {
      return new Response(`data: ${body}\n\n`, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  });
}

beforeEach(() => {
  vi.stubEnv('GOOGLE_GEMINI_BASE_URL', undefined);
  vi.stubEnv('GOOGLE_VERTEX_BASE_URL', undefined);
  vi.stubEnv('GOOGLE_GENAI_USE_VERTEXAI', undefined);
  vi.stubEnv('GOOGLE_GENAI_USE_ENTERPRISE', undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const messages = [createUserMessage('hello')];

function assertBare(reply: TUniversalMessage): void {
  for (const key of USAGE_KEYS) {
    expect(reply).not.toHaveProperty(key);
    expect(reply.metadata ?? {}).not.toHaveProperty(key);
  }
}

async function viaChat(provider: GeminiProvider): Promise<{
  states: IProviderCallStatement[];
  replies: TUniversalMessage[];
}> {
  const states: IProviderCallStatement[] = [];
  const reply = await provider.chat(messages, {
    model: 'gemini-3-flash-preview',
    onSettlement: (s) => states.push(s),
  });
  return { states, replies: [reply] };
}

async function viaStream(provider: GeminiProvider): Promise<{
  states: IProviderCallStatement[];
  replies: TUniversalMessage[];
}> {
  const states: IProviderCallStatement[] = [];
  const replies: TUniversalMessage[] = [];
  for await (const chunk of provider.chatStream(messages, {
    model: 'gemini-3-flash-preview',
    onSettlement: (s) => states.push(s),
  })) {
    replies.push(chunk);
  }
  return { states, replies };
}

describe.each([
  ['chat', viaChat],
  ['chatStream', viaStream],
])('Gemini call statement from %s', (_name, run) => {
  it('states exactly once with raw usage, an estimated cost and the response id; the reply is bare', async () => {
    stubWire(15);
    const { states, replies } = await run(new GeminiProvider({ apiKey: 'test-key' }));
    expect(states).toHaveLength(1);
    expect(states[0]?.usage).toEqual({ promptTokens: 10, completionTokens: 5, totalTokens: 15 });
    expect(states[0]?.requestId).toBe('resp_wire_1');
    expect(states[0]?.cost).toMatchObject({ status: 'estimated' });
    expect(replies.length).toBeGreaterThan(0);
    replies.forEach(assertBare);
  });

  it('states a total that disagrees with its parts raw', async () => {
    stubWire(99);
    const { states } = await run(new GeminiProvider({ apiKey: 'test-key' }));
    expect(states).toHaveLength(1);
    expect(states[0]?.usage?.totalTokens).toBe(99);
    expect(states[0]?.usage).toMatchObject({ promptTokens: 10, completionTokens: 5 });
  });

  it('costs nothing known off the vendor origin', async () => {
    stubWire(15);
    const provider = new GeminiProvider({ apiKey: 'test-key' });
    // A client whose base URL was redirected by an option is not the vendor endpoint.
    (provider as unknown as { client: { httpOptions: { baseUrl: string } } }).client.httpOptions = {
      baseUrl: 'https://proxy.example.test',
    };
    const { states } = await run(provider);
    expect(states).toHaveLength(1);
    expect(states[0]?.cost).toEqual({ status: 'unknown', reason: 'unverified-endpoint' });
  });

  it('costs nothing known when the base-URL environment variable redirects the client', async () => {
    stubWire(15);
    vi.stubEnv('GOOGLE_GEMINI_BASE_URL', 'https://proxy.example.test');
    const { states } = await run(new GeminiProvider({ apiKey: 'test-key' }));
    expect(states).toHaveLength(1);
    expect(states[0]?.cost).toEqual({ status: 'unknown', reason: 'unverified-endpoint' });
  });
});
