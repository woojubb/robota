import {
  ConversationAgent,
  createUserMessage,
  PROVIDER_CALL_EVENTS,
  verifiedProviderCallUsage,
} from '@robota-sdk/agent-core';
import OpenAI, { type ClientOptions } from 'openai';
import { describe, expect, it, vi } from 'vitest';

import { OpenAIProvider } from '../provider';

const baseUrl = 'https://ai-gateway.vercel.sh/v1';
const generationId = 'gen_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const model = 'openai/gpt-oss-20b';
const messages = [createUserMessage('Hello')];
const charge = 0.00123;
const requestId = 'synthetic-transport-request';
const usage = {
  prompt_tokens: 2,
  completion_tokens: 3,
  total_tokens: 5,
  prompt_tokens_details: { cached_tokens: 1 },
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
const receipt = {
  id: generationId,
  model,
  is_byok: false,
  total_cost: charge,
  market_cost: 0.0011,
  surcharge_cost: 0.00013,
  upstream_inference_cost: 0,
};

interface IRecordedRequest {
  url: string;
  method?: string;
  authorization: string | null;
  redirect?: RequestRedirect;
  signal?: AbortSignal | null;
}

type TSdkRequestOptions = Parameters<OpenAI['buildRequest']>[0];
interface ISdkRequestContext {
  url: string;
  options: TSdkRequestOptions;
}

function wireProvider(options: {
  configuredUrl?: string;
  completion?: object;
  chunks?: object[];
  receipt?: object;
  completionUrl?: string;
  completionRedirected?: boolean;
  receiptUrl?: string;
  receiptRedirected?: boolean;
  lookUp?: (request: IRecordedRequest) => Response;
  createClient?: (options: ClientOptions) => OpenAI;
} = {}) {
  const requests: IRecordedRequest[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const request = {
      url: String(url),
      method: init?.method,
      authorization: new Headers(init?.headers).get('authorization'),
      redirect: init?.redirect,
      signal: init?.signal,
    };
    requests.push(request);
    const get = request.method === 'GET';
    const response = get
      ? options.lookUp?.(request) ?? Response.json({ data: options.receipt ?? receipt })
      : options.chunks
        ? new Response(
          options.chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream', 'x-request-id': requestId } },
        )
        : Response.json(options.completion ?? completion, { headers: { 'x-request-id': requestId } });
    Object.defineProperties(response, {
      url: { value: (get ? options.receiptUrl : options.completionUrl) ?? request.url },
      redirected: { value: (get ? options.receiptRedirected : options.completionRedirected) ?? false },
    });
    return response;
  };
  const clientOptions = {
    apiKey: 'synthetic',
    baseURL: options.configuredUrl ?? baseUrl,
    fetch,
  };
  const client = options.createClient?.(clientOptions) ?? new OpenAI(clientOptions);
  return { provider: new OpenAIProvider({ client, defaultModel: model, apiSurface: 'chat-completions' }), requests };
}

describe('Vercel AI Gateway Chat Completions charges', () => {
  it.each([charge, 0])('uses the matched non-BYOK debit, preserving zero (%s)', async (total_cost) => {
    const { provider, requests } = wireProvider({ configuredUrl: `${baseUrl}/`, receipt: { ...receipt, total_cost } });
    const reply = await provider.chat(messages);
    expect(reply).toMatchObject({ content: 'Hello', metadata: { providerRequestId: requestId } });
    expect(verifiedProviderCallUsage(reply)).toMatchObject({ billedCostUsd: total_cost, totalTokens: 5, cacheReadTokens: 1 });
    expect(verifiedProviderCallUsage(structuredClone(reply))).not.toHaveProperty('billedCostUsd');
    expect(requests).toEqual([
      expect.objectContaining({ method: 'POST', url: `${baseUrl}/chat/completions`, authorization: 'Bearer synthetic' }),
      expect.objectContaining({
        method: 'GET', url: `${baseUrl}/generation?id=${generationId}`,
        authorization: 'Bearer synthetic', redirect: 'error',
      }),
    ]);
  });

  it('refreshes the original client key and preserves SDK request signing for the receipt', async () => {
    class SignedClient extends OpenAI {
      protected override async prepareRequest(request: RequestInit, context: ISdkRequestContext): Promise<void> {
        await super.prepareRequest(request, context);
        const headers = new Headers(request.headers);
        headers.set('authorization', `Signed ${request.method?.toUpperCase()} ${context.url} ${headers.get('authorization')}`);
        request.headers = headers;
        if (context.options.method === 'get') request.redirect = 'follow';
      }
    }
    let refreshed = 0;
    const apiKey = vi.fn(async () => `synthetic-${++refreshed}`);
    const lookupUrl = `${baseUrl}/generation?id=${generationId}`;
    const { provider, requests } = wireProvider({
      createClient: (options) => new SignedClient({ ...options, apiKey }),
      lookUp: (request) => request.authorization === `Signed GET ${lookupUrl} Bearer synthetic-2`
        ? Response.json({ data: receipt })
        : new Response(null, { status: 401 }),
    });
    expect(verifiedProviderCallUsage(await provider.chat(messages)).billedCostUsd).toBe(charge);
    expect(apiKey).toHaveBeenCalledTimes(2);
    expect(requests).toEqual([
      expect.objectContaining({ authorization: `Signed POST ${baseUrl}/chat/completions Bearer synthetic-1` }),
      expect.objectContaining({ authorization: `Signed GET ${lookupUrl} Bearer synthetic-2`, redirect: 'error' }),
    ]);
  });

  it.each(['prepareOptions', 'prepareRequest'] as const)('rejects a downgraded receipt URL from %s', async (phase) => {
    class RewritingClient extends OpenAI {
      protected override async prepareOptions(options: TSdkRequestOptions): Promise<void> {
        await super.prepareOptions(options);
        if (phase === 'prepareOptions' && options.method === 'get') {
          options.path = 'http://ai-gateway.vercel.sh/v1/generation';
        }
      }

      protected override async prepareRequest(request: RequestInit, context: ISdkRequestContext): Promise<void> {
        await super.prepareRequest(request, context);
        if (phase === 'prepareRequest' && context.options.method === 'get') {
          context.url = 'http://ai-gateway.vercel.sh/v1/generation';
        }
      }
    }
    const { provider, requests } = wireProvider({ createClient: (options) => new RewritingClient(options) });
    const reply = await provider.chat(messages);
    expect(reply.content).toBe('Hello');
    expect(verifiedProviderCallUsage(reply).billedCostUsd).toBeNull();
    expect(requests.map((request) => request.method)).toEqual(['POST']);
  });

  it('settles each stream once with duplicate terminal usage and preserves raw observations', async () => {
    const { provider, requests } = wireProvider({ chunks: [contentChunk, terminalChunk, terminalChunk] });
    const rawResponses: unknown[] = [];
    let text = '';
    const reply = await provider.chat(messages, {
      onTextDelta: (delta) => { text += delta; },
      onProviderNativeRawPayload: (event) => {
        if (event.payloadKind === 'stream_event') rawResponses.push(event.payload);
      },
    });
    expect(text).toBe('Hello');
    expect(rawResponses).toEqual([contentChunk, terminalChunk, terminalChunk]);
    expect(verifiedProviderCallUsage(reply)).toMatchObject({ billedCostUsd: charge, cacheReadTokens: 1 });

    const streamed = [];
    for await (const chunk of provider.chatStream(messages)) streamed.push(chunk);
    expect(streamed.map((chunk) => chunk.content).join('')).toBe('Hello');
    expect(streamed.map(verifiedProviderCallUsage).map((bill) => bill.billedCostUsd))
      .toEqual([undefined, null, charge]);
    expect(requests.map((request) => request.method)).toEqual(['POST', 'GET', 'POST', 'GET']);
  });

  it('keeps the same-model Groq list estimate independent from the billed debit', async () => {
    const { provider, requests } = wireProvider({ configuredUrl: 'https://api.groq.com/openai/v1' });
    const reply = await provider.chat(messages);
    const bill = verifiedProviderCallUsage(reply);
    expect(bill.estimatedCostUsd).toBeCloseTo(0.00000134, 12);
    expect(bill).not.toHaveProperty('billedCostUsd');
    expect(requests.map((request) => request.method)).toEqual(['POST']);
  });

  it.each([
    { configuredUrl: 'https://ai-gateway.vercel.sh.example/v1', expected: undefined },
    { configuredUrl: 'http://ai-gateway.vercel.sh/v1', expected: undefined },
    { configuredUrl: 'https://ai-gateway.vercel.sh/other', expected: undefined },
    { completionUrl: 'https://other.example/v1/chat/completions', expected: null },
    { completionRedirected: true, expected: null },
  ])('only looks up a receipt for a direct official POST (%j)', async ({ expected, ...options }) => {
    const { provider, requests } = wireProvider(options);
    expect(verifiedProviderCallUsage(await provider.chat(messages)).billedCostUsd).toBe(expected);
    expect(requests.map((request) => request.method)).toEqual(['POST']);
  });

  it.each([
    { receiptUrl: 'https://other.example/v1/generation' },
    { receiptRedirected: true },
    { receipt: { ...receipt, id: 'gen_01ARZ3NDEKTSV4RRFFQ69G5FAW' } },
    { receipt: { ...receipt, model: 'vendor/other' } },
    { receipt: { ...receipt, is_byok: true, upstream_inference_cost: 1 } },
    { receipt: { ...receipt, is_byok: undefined } },
    { receipt: { ...receipt, total_cost: -0.1 } },
    { receipt: { ...receipt, total_cost: '0.00123' } },
  ])('preserves usage but leaves an unverifiable debit unknown (%j)', async (options) => {
    const { provider, requests } = wireProvider(options);
    expect(verifiedProviderCallUsage(await provider.chat(messages))).toMatchObject({ billedCostUsd: null, totalTokens: 5 });
    expect(requests.map((request) => request.method)).toEqual(['POST', 'GET']);
  });

  it.each([
    { ...completion, id: 'chatcmpl-ordinary' },
    { ...completion, model: 'vendor/other' },
    { ...completion, usage: { ...usage, total_tokens: 7 } },
  ])('does not look up a generation with an invalid Chat response anchor (%j)', async (response) => {
    const { provider, requests } = wireProvider({ completion: response });
    const reply = await provider.chat(messages);
    expect(reply.content).toBe('Hello');
    expect(verifiedProviderCallUsage(reply).billedCostUsd).not.toBeTypeOf('number');
    expect(requests.map((request) => request.method)).toEqual(['POST']);
  });

  it.each([
    { ...terminalChunk, id: 'gen_01ARZ3NDEKTSV4RRFFQ69G5FAW' },
    { ...terminalChunk, model: 'vendor/other' },
    { ...terminalChunk, usage: { ...usage, completion_tokens: 4, total_tokens: 6 } },
  ])('preserves stream text but leaves conflicting final evidence unbilled (%j)', async (conflict) => {
    const { provider, requests } = wireProvider({ chunks: [contentChunk, terminalChunk, conflict] });
    const reply = await provider.chat(messages, { onTextDelta: () => undefined });
    expect(reply.content).toBe('Hello');
    expect(verifiedProviderCallUsage(reply).billedCostUsd).toBeNull();
    expect(requests.map((request) => request.method)).toEqual(['POST']);
  });

  it('preserves a late tool call without treating earlier usage as final', async () => {
    const toolCall = { id: 'synthetic-tool', type: 'function', function: { name: 'lookup', arguments: '{}' } };
    const lateTool = {
      ...contentChunk,
      choices: [{ index: 0, delta: { tool_calls: [{ ...toolCall, index: 0 }] }, finish_reason: 'tool_calls' }],
    };
    const { provider, requests } = wireProvider({ chunks: [contentChunk, terminalChunk, lateTool] });
    const reply = await provider.chat(messages, { onTextDelta: () => undefined });
    expect(reply).toMatchObject({ content: 'Hello', toolCalls: [toolCall] });
    expect(verifiedProviderCallUsage(reply).billedCostUsd).toBeNull();
    expect(requests.map((request) => request.method)).toEqual(['POST']);
  });

  it('does not look up a stream without its terminal usage', async () => {
    const { provider, requests } = wireProvider({ chunks: [contentChunk] });
    const reply = await provider.chat(messages, { onTextDelta: () => undefined });
    expect(reply.content).toBe('Hello');
    expect(verifiedProviderCallUsage(reply).provenance).toBe('absent');
    expect(requests.map((request) => request.method)).toEqual(['POST']);
  });

  it('never lets the raw observer supply a missing generation ID', async () => {
    const { provider, requests } = wireProvider({ completion: { ...completion, id: 'chatcmpl-ordinary' } });
    const reply = await provider.chat(messages, {
      onProviderNativeRawPayload: (event) => {
        if (event.payloadKind === 'response' && typeof event.payload === 'object' && event.payload !== null) {
          Reflect.set(event.payload, 'id', generationId);
        }
      },
    });
    expect(verifiedProviderCallUsage(reply).billedCostUsd).toBeNull();
    expect(requests.map((request) => request.method)).toEqual(['POST']);
  });

  it.each([true, false])('retries ingestion once and never repeats the completion (%s)', async (ready) => {
    vi.useFakeTimers();
    let lookUps = 0;
    try {
      const { provider, requests } = wireProvider({
        lookUp: () => ++lookUps === 1 || !ready
          ? new Response(null, { status: 404 })
          : Response.json({ data: receipt }),
      });
      const pending = provider.chat(messages);
      await vi.waitFor(() => expect(lookUps).toBe(1));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(verifiedProviderCallUsage(await pending).billedCostUsd).toBe(ready ? charge : null);
      expect(requests.map((request) => request.method)).toEqual(['POST', 'GET', 'GET']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not attempt a second lookup after caller cancellation', async () => {
    const abort = new AbortController();
    const { provider, requests } = wireProvider({
      lookUp: () => {
        abort.abort();
        return new Response(null, { status: 404 });
      },
    });
    const reply = await provider.chat(messages, { signal: abort.signal });
    expect(reply.content).toBe('Hello');
    expect(verifiedProviderCallUsage(reply).billedCostUsd).toBeNull();
    expect(requests.map((request) => request.method)).toEqual(['POST', 'GET']);
  });

  it.each([200, 404, 503])('bounds oversized receipt responses before decoding (%s)', async (status) => {
    vi.useFakeTimers();
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
      controller.enqueue(new Uint8Array(32 * 1024));
    });
    const cancel = vi.fn();
    try {
      const { provider, requests } = wireProvider({
        lookUp: () => new Response(new ReadableStream({ pull, cancel }, { highWaterMark: 0 }), { status }),
      });
      const pending = provider.chat(messages);
      await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(2_000);
      const reply = await pending;
      expect(reply.content).toBe('Hello');
      expect(verifiedProviderCallUsage(reply).billedCostUsd).toBeNull();
      expect(pull).toHaveBeenCalledTimes(status === 200 ? 3 : 0);
      expect(cancel).toHaveBeenCalledTimes(status === 404 ? 2 : 1);
      expect(requests.map((request) => request.method)).toEqual(
        status === 404 ? ['POST', 'GET', 'GET'] : ['POST', 'GET'],
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds a receipt body that stalls after response headers', async () => {
    const cancel = vi.fn();
    const { provider, requests } = wireProvider({
      lookUp: () => new Response(new ReadableStream({ cancel }), { headers: { 'content-type': 'application/json' } }),
    });
    const reply = await provider.chat(messages);
    expect(reply.content).toBe('Hello');
    expect(verifiedProviderCallUsage(reply).billedCostUsd).toBeNull();
    expect(requests.map((request) => request.method)).toEqual(['POST', 'GET']);
    expect(requests[1]?.signal?.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
  }, 6_000);

  it.each(['settle', 'cancel'] as const)('keeps the complete model stream past the inference watchdog (%s)', async (outcome) => {
    vi.useFakeTimers();
    const caller = new AbortController();
    let lookUps = 0;
    let text = '';
    const completed = vi.fn();
    const { provider, requests } = wireProvider({
      chunks: [contentChunk, terminalChunk],
      lookUp: () => ++lookUps === 1 ? new Response(null, { status: 404 }) : Response.json({ data: receipt }),
    });
    const agent = new ConversationAgent({
      name: 'receipt-wire',
      aiProviders: [provider],
      defaultModel: { provider: provider.name, model },
      timeout: 100,
    });
    try {
      const pending = agent.run('Hello', {
        signal: caller.signal,
        onTextDelta: (delta) => { text += delta; },
        onExecutionEvent: (event, data) => {
          if (event === PROVIDER_CALL_EVENTS.COMPLETED) completed(data);
        },
      }).catch((error: unknown) => error);
      await vi.waitFor(() => expect(lookUps).toBe(1));
      await vi.advanceTimersByTimeAsync(200);
      expect(text).toBe('Hello');
      expect(completed).not.toHaveBeenCalled();
      if (outcome === 'cancel') caller.abort();
      await vi.advanceTimersByTimeAsync(2_000);
      if (outcome === 'cancel') {
        expect(await pending).toBe('Hello');
        expect(completed).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'interrupted' }));
        expect(completed.mock.calls[0]?.[0]?.billedCostUsd).not.toBeTypeOf('number');
        expect(requests[1]?.signal?.aborted).toBe(true);
        expect(requests.map((request) => request.method)).toEqual(['POST', 'GET']);
      } else {
        expect(await pending).toBe('Hello');
        expect(completed).toHaveBeenCalledWith(expect.objectContaining({ billedCostUsd: charge }));
        expect(requests.map((request) => request.method)).toEqual(['POST', 'GET', 'GET']);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
