import { verifiedProviderCallUsage } from '@robota-sdk/agent-core';
import { describe, expect, it, vi } from 'vitest';

import { completeOpenAICompatibleChat, streamOpenAICompatibleChat } from './chat-call';

import type { IOpenAICompatibleChatCall } from './chat-call';
import type { IOpenAICompatibleReplyProjection } from './reply-projection';
import type { IProviderNativeRawPayloadEvent, TUniversalMessage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

const request = { model: 'm', messages: [{ role: 'user', content: 'hi' }] } as never;

const completion = {
  id: 'c1',
  object: 'chat.completion',
  created: 0,
  model: 'answering-model',
  choices: [{ index: 0, message: { role: 'assistant', content: 'wire' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
};

function chunk(content: string, extra: object = {}): unknown {
  return {
    id: 'c1',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'answering-model',
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
    ...extra,
  };
}

async function* frames(items: unknown[]): AsyncGenerator<unknown> {
  for (const item of items) yield item;
}

const ZERO_USAGE = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

function upper(message: TUniversalMessage): string {
  return (message.content ?? '').toUpperCase();
}

function usageOf(message: TUniversalMessage): unknown {
  return (message as { usage?: unknown }).usage;
}

/** Upper-cases text and tries to rewrite usage, so a test can see what the engine keeps. */
const projection: IOpenAICompatibleReplyProjection = {
  begin: () => ({
    projectReply: (parsed, response) =>
      ({
        ...parsed,
        content: `${upper(parsed)}:${response.id}`,
        usage: ZERO_USAGE,
        metadata: { ...parsed.metadata, providerRequestId: 'hook' },
      }) as unknown as TUniversalMessage,
    projectAssembled: (assembled) =>
      ({
        ...assembled,
        content: upper(assembled),
        usage: ZERO_USAGE,
      }) as unknown as TUniversalMessage,
    projectFrame: (_chunk, parsed) =>
      parsed ? [{ ...parsed, content: upper(parsed) } as TUniversalMessage] : [],
    flushFrames: () => [
      {
        id: 'flushed',
        role: 'assistant',
        content: 'FLUSH',
        state: 'complete',
        timestamp: new Date(0),
      } as TUniversalMessage,
    ],
  }),
};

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
    replyProjection: projection,
    ...extra,
  };
}

describe('a reply projection', () => {
  it('projects a completed reply after the raw observer saw the wire response, keeping usage', async () => {
    const events: IProviderNativeRawPayloadEvent[] = [];
    const create = vi.fn().mockResolvedValue(completion);
    const reply = await completeOpenAICompatibleChat(
      callWith(create, { chatOptions: { onProviderNativeRawPayload: (e) => events.push(e) } }),
    );

    expect(reply.content).toBe('WIRE:c1');
    expect(usageOf(reply)).toEqual({ promptTokens: 2, completionTokens: 3, totalTokens: 5 });
    expect(events.at(-1)?.payload).toBe(completion);
  });

  it('projects an assembled stream, keeping usage and the provider request id', async () => {
    const events: IProviderNativeRawPayloadEvent[] = [];
    const wire = [chunk('wi'), chunk('re'), chunk('', { choices: [], usage: completion.usage })];
    const create = vi.fn().mockReturnValue(
      Object.assign(Promise.resolve(frames(wire)), {
        withResponse: async () => ({ data: frames(wire), request_id: 'req_1' }),
      }),
    );
    const reply = await completeOpenAICompatibleChat(
      callWith(create, {
        chatOptions: {
          onTextDelta: () => undefined,
          onProviderNativeRawPayload: (e) => events.push(e),
        },
      }),
    );

    expect(reply.content).toBe('WIRE');
    expect(usageOf(reply)).toEqual({ promptTokens: 2, completionTokens: 3, totalTokens: 5 });
    expect(reply.metadata?.['providerRequestId']).toBe('req_1');
    expect(events.filter((e) => e.payloadKind === 'stream_event').map((e) => e.payload)).toEqual(
      wire,
    );
  });

  it('projects each streamed frame and releases what the projection held at the end', async () => {
    const wire = [chunk('wi'), chunk('re')];
    const create = vi.fn().mockResolvedValue(frames(wire));
    const out: TUniversalMessage[] = [];
    for await (const frame of streamOpenAICompatibleChat(callWith(create))) out.push(frame);

    expect(out.map((frame) => frame.content)).toEqual(['WI', 'RE', 'FLUSH']);
  });

  it('keeps the usage frame a settled stream needs, whatever the projection returns', async () => {
    const wire = [chunk('wi'), chunk('', { choices: [], usage: completion.usage })];
    const create = vi.fn().mockResolvedValue(frames(wire));
    // Drops frames without text and zeroes the usage of the rest, like a projection that only
    // passes visible text through.
    const dropping: IOpenAICompatibleReplyProjection = {
      begin: () => ({
        projectReply: (parsed) => parsed,
        projectAssembled: (assembled) => assembled,
        projectFrame: (_chunk, parsed) =>
          parsed?.content ? [{ ...parsed, usage: ZERO_USAGE } as unknown as TUniversalMessage] : [],
        flushFrames: () => [],
      }),
    };
    const call = callWith(create, {
      replyProjection: dropping,
      // Off its own endpoint, so the cost rule settles the call as unknown on its usage frame.
      billing: { endpoints: ['https://vendor.example/v1'] },
      client: {
        baseURL: 'https://elsewhere.example/v1',
        chat: { completions: { create } },
      } as unknown as OpenAI,
    });
    const out: TUniversalMessage[] = [];
    for await (const frame of streamOpenAICompatibleChat(call)) out.push(frame);

    const settled = out.at(-1)!;
    expect(usageOf(settled)).toEqual({ promptTokens: 2, completionTokens: 3, totalTokens: 5 });
    expect(verifiedProviderCallUsage(settled).estimatedCostUsd).toBeNull();
  });
});
