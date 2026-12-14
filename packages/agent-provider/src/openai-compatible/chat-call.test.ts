import { describe, expect, it, vi } from 'vitest';

import { completeOpenAICompatibleChat, streamOpenAICompatibleChat } from './chat-call';

import type { IOpenAICompatibleChatCall } from './chat-call';
import type {
  IProviderCallStatement,
  IProviderNativeRawPayloadEvent,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

const request = { model: 'm', messages: [{ role: 'user', content: 'hi' }] } as never;

const completion = {
  id: 'c1',
  object: 'chat.completion',
  created: 0,
  model: 'answering-model',
  choices: [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }],
};

function chunk(content: string, finish: string | null = null): unknown {
  return {
    id: 'c1',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'answering-model',
    choices: [{ index: 0, delta: { content }, finish_reason: finish }],
  };
}

async function* frames(items: unknown[]): AsyncGenerator<unknown> {
  for (const item of items) yield item;
}

function callWith(
  create: ReturnType<typeof vi.fn>,
  extra: Partial<IOpenAICompatibleChatCall> = {},
): IOpenAICompatibleChatCall {
  return {
    client: { chat: { completions: { create } } } as unknown as OpenAI,
    provider: 'vendor-x',
    label: 'VendorX',
    request,
    chatOptions: undefined,
    ...extra,
  };
}

async function collect(stream: AsyncIterable<TUniversalMessage>): Promise<TUniversalMessage[]> {
  const out: TUniversalMessage[] = [];
  for await (const message of stream) out.push(message);
  return out;
}

describe('completeOpenAICompatibleChat', () => {
  it('makes one create call and names the answering model', async () => {
    const create = vi.fn().mockResolvedValue(completion);
    const reply = await completeOpenAICompatibleChat(callWith(create));

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(request);
    expect(reply.content).toBe('hello');
    expect(reply.metadata?.['model']).toBe('answering-model');
  });

  it('emits the raw request then the raw response under the vendor name, in order', async () => {
    const events: IProviderNativeRawPayloadEvent[] = [];
    const create = vi.fn().mockResolvedValue(completion);
    await completeOpenAICompatibleChat(
      callWith(create, { chatOptions: { onProviderNativeRawPayload: (e) => events.push(e) } }),
    );

    expect(events.map((e) => [e.provider, e.payloadKind])).toEqual([
      ['vendor-x', 'request'],
      ['vendor-x', 'response'],
    ]);
  });

  it('states the request id from the response body, and the reply carries none', async () => {
    const states: IProviderCallStatement[] = [];
    const create = vi.fn().mockResolvedValue({ ...completion, _request_id: 'req_body' });
    const reply = await completeOpenAICompatibleChat(
      callWith(create, { chatOptions: { onSettlement: (s) => states.push(s) } }),
    );
    expect(states.map((s) => s.requestId)).toEqual(['req_body']);
    expect(reply.metadata).not.toHaveProperty('providerRequestId');
  });

  it('states the request id from response metadata', async () => {
    const states: IProviderCallStatement[] = [];
    const call = Promise.resolve(completion) as Promise<unknown> & { withResponse: () => unknown };
    call.withResponse = async () => ({ data: completion, request_id: 'req_header' });
    await completeOpenAICompatibleChat(
      callWith(vi.fn().mockReturnValue(call), {
        chatOptions: { onSettlement: (s) => states.push(s) },
      }),
    );
    expect(states.map((s) => s.requestId)).toEqual(['req_header']);
  });

  it('streams and assembles when a text-delta callback is present, adding stream and usage options', async () => {
    const deltas: string[] = [];
    const create = vi.fn().mockResolvedValue(frames([chunk('he'), chunk('llo', 'stop')]));
    const reply = await completeOpenAICompatibleChat(
      callWith(create, { streamUsage: true, onTextDelta: (d) => deltas.push(d) }),
    );

    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0]).toEqual({
      ...(request as object),
      stream: true,
      stream_options: { include_usage: true },
    });
    expect(deltas.join('')).toBe('hello');
    expect(reply.content).toBe('hello');
  });

  it('carries the vendor label on errors', async () => {
    const create = vi.fn().mockRejectedValue(Object.assign(new Error('boom'), { status: 500 }));
    await expect(completeOpenAICompatibleChat(callWith(create))).rejects.toMatchObject({
      message: expect.stringContaining('boom'),
      provider: 'vendor-x',
    });
  });
});

describe('streamOpenAICompatibleChat', () => {
  it('observes each payload before parsing it, in order, under the vendor name', async () => {
    const order: string[] = [];
    const create = vi.fn().mockResolvedValue(frames([chunk('a'), chunk('b', 'stop')]));
    const messages: TUniversalMessage[] = [];
    for await (const message of streamOpenAICompatibleChat(
      callWith(create, {
        chatOptions: {
          onProviderNativeRawPayload: (e) => order.push(`${e.provider}:${e.payloadKind}`),
        },
      }),
    )) {
      order.push(`parsed:${message.content}`);
      messages.push(message);
    }

    expect(order).toEqual([
      'vendor-x:request',
      'vendor-x:stream_event',
      'parsed:a',
      'vendor-x:stream_event',
      'parsed:b',
    ]);
  });

  it('states the request id from response metadata once, and no frame carries it', async () => {
    const states: IProviderCallStatement[] = [];
    const call = Promise.resolve(frames([chunk('a')])) as Promise<unknown> & {
      withResponse: () => unknown;
    };
    call.withResponse = async () => ({ data: frames([chunk('a')]), request_id: 'req_stream' });
    const out = await collect(
      streamOpenAICompatibleChat(
        callWith(vi.fn().mockReturnValue(call), {
          chatOptions: { onSettlement: (s) => states.push(s) },
        }),
      ),
    );
    expect(states.map((s) => s.requestId)).toEqual(['req_stream']);
    expect(out[0]?.metadata).not.toHaveProperty('providerRequestId');
  });

  it('yields no frame for a usage-only chunk and states its usage after the last frame', async () => {
    const usageChunk = {
      id: 'c1',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'answering-model',
      choices: [],
      usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
    };
    const order: string[] = [];
    const create = vi.fn().mockResolvedValue(frames([chunk('a', 'stop'), usageChunk]));
    for await (const message of streamOpenAICompatibleChat(
      callWith(create, {
        streamUsage: true,
        chatOptions: { onSettlement: (s) => order.push(`state:${s.usage?.totalTokens}`) },
      }),
    )) {
      order.push(`frame:${message.content}`);
      expect(message).not.toHaveProperty('usage');
    }
    expect(order).toEqual(['frame:a', 'state:3']);
  });

  it('ends at once when the signal aborts, even with a frame pending', async () => {
    const controller = new AbortController();
    async function* hanging(): AsyncGenerator<unknown> {
      yield chunk('first');
      await new Promise<void>(() => undefined);
    }
    const create = vi.fn().mockResolvedValue(hanging());
    const received: string[] = [];
    const done = (async () => {
      for await (const message of streamOpenAICompatibleChat(
        callWith(create, { chatOptions: { signal: controller.signal } }),
      )) {
        received.push(String(message.content));
        controller.abort();
      }
    })();

    await done;
    expect(received).toEqual(['first']);
  });

  it('carries the vendor label on errors', async () => {
    const create = vi.fn().mockRejectedValue(Object.assign(new Error('down'), { status: 503 }));
    await expect(collect(streamOpenAICompatibleChat(callWith(create)))).rejects.toMatchObject({
      provider: 'vendor-x',
    });
  });
});
