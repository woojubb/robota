/**
 * A model that thinks without showing it sends only `ping` events, and the SDK drops them. The
 * adapter must still report that the connection is alive: captured at the SDK's own fetch.
 */
import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';

import { AnthropicProvider } from '../provider';

import type { IChatOptions, TUniversalMessage } from '@robota-sdk/agent-core';

const event = (name: string, data: object): string =>
  `event: ${name}\ndata: ${JSON.stringify({ type: name, ...data })}\n\n`;

const START = event('message_start', {
  message: {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 0 },
  },
});
const PING = event('ping', {});
const REPLY = [
  event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
  event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'hi' } }),
  event('content_block_stop', { index: 0 }),
  event('message_delta', {
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 1 },
  }),
  event('message_stop', {}),
].join('');

const messages: TUniversalMessage[] = [
  { id: 'u1', role: 'user', content: 'hello', state: 'complete', timestamp: new Date() },
];

/** A provider over the real SDK, whose response body the test writes piece by piece. */
function served() {
  let body!: ReadableStreamDefaultController<Uint8Array>;
  const fetch = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        body = controller;
        init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  };
  const provider = new AnthropicProvider({
    client: new Anthropic({ apiKey: 'test-key', fetch, maxRetries: 0 }),
  });
  const encoder = new TextEncoder();
  return {
    provider,
    send: async (text: string): Promise<void> => {
      body.enqueue(encoder.encode(text));
      await new Promise((resolve) => setTimeout(resolve, 5));
    },
    end: () => body.close(),
  };
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

describe('connection activity', () => {
  it('reports a ping, which reaches nobody who only reads the stream', async () => {
    const { provider, send, end } = served();
    let arrivals = 0;
    const events: string[] = [];
    const options: IChatOptions = {
      model: 'claude-haiku-5-5',
      onConnectionActivity: () => (arrivals += 1),
      onProviderNativeRawPayload: ({ payloadKind, payload }) => {
        if (payloadKind === 'stream_event') events.push((payload as { type: string }).type);
      },
    };
    const reply = provider.chat(messages, options);
    await settle();
    await send(START);
    expect(arrivals).toBe(1);
    await send(PING);
    await send(PING);
    expect(arrivals).toBe(3);
    expect(events).toEqual(['message_start']);
    await send(REPLY);
    end();
    expect((await reply).content).toBe('hi');
    expect(events).not.toContain('ping');
  });

  it('reports a ping of the streaming call too', async () => {
    const { provider, send, end } = served();
    let arrivals = 0;
    const text: string[] = [];
    const reading = (async () => {
      for await (const chunk of provider.chatStream(messages, {
        model: 'claude-haiku-5-5',
        onConnectionActivity: () => (arrivals += 1),
      })) {
        if (typeof chunk.content === 'string') text.push(chunk.content);
      }
    })();
    await settle();
    await send(START);
    await send(PING);
    expect(arrivals).toBe(2);
    await send(REPLY);
    end();
    await reading;
    expect(text.join('')).toBe('hi');
  });

  it('leaves a body alone that is no web stream', async () => {
    const encoder = new TextEncoder();
    const body = (async function* () {
      yield encoder.encode(START + REPLY);
    })();
    const fetch = async (): Promise<Response> => {
      const response = new Response(null, { headers: { 'content-type': 'text/event-stream' } });
      Object.defineProperty(response, 'body', { value: body });
      return response;
    };
    const provider = new AnthropicProvider({
      client: new Anthropic({ apiKey: 'test-key', fetch, maxRetries: 0 }),
    });
    const reply = await provider.chat(messages, {
      model: 'claude-haiku-5-5',
      onConnectionActivity: () => {},
    });
    expect(reply.content).toBe('hi');
  });

  it('still lets the caller abort a call that is being watched', async () => {
    const { provider, send } = served();
    const controller = new AbortController();
    const reply = provider.chat(messages, {
      model: 'claude-haiku-5-5',
      signal: controller.signal,
      onConnectionActivity: () => {},
    });
    await settle();
    await send(START);
    controller.abort();
    await expect(reply).resolves.toMatchObject({ role: 'assistant', content: '' });
  });
});
