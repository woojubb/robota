import { createUserMessage, verifiedProviderCallUsage } from '@robota-sdk/agent-core';
import { describe, expect, it, vi } from 'vitest';

import { isOnEndpoint, stateCostOffEndpoint } from './call-billing';
import { completeOpenAICompatibleChat, streamOpenAICompatibleChat } from './chat-call';

import type { IOpenAICompatibleCharge, IOpenAICompatibleChargeObserver } from './call-billing';
import type { IOpenAICompatibleChatCall } from './chat-call';
import type { TUniversalMessage } from '@robota-sdk/agent-core';
import type OpenAI from 'openai';

const ENDPOINT = 'https://billing.example/v1';
const request = { model: 'm', messages: [{ role: 'user', content: 'hi' }] } as never;
const usage = { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 };

const completion = {
  id: 'c1',
  object: 'chat.completion',
  created: 0,
  model: 'm',
  choices: [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }],
  usage: { ...usage, cost: 0.5 },
};
const text = {
  id: 'c1',
  object: 'chat.completion.chunk',
  created: 0,
  model: 'm',
  choices: [{ index: 0, delta: { content: 'hello' }, finish_reason: 'stop' }],
  usage: null,
};
const terminal = { ...text, choices: [], usage: { ...usage, cost: 0.5 } };

async function* frames(items: unknown[]): AsyncGenerator<unknown> {
  for (const item of items) yield item;
}

interface IScriptedCharge {
  charge: IOpenAICompatibleCharge;
  begin: ReturnType<typeof vi.fn>;
}

/** A reader that takes its amount from the wire's `usage.cost`, at the moment the wire shows it. */
function scriptedCharge(): IScriptedCharge {
  const begin = vi.fn((): IOpenAICompatibleChargeObserver => {
    let cost: number | null = null;
    const read = (value: OpenAI.CompletionUsage | null | undefined): void => {
      const stated = (value as { cost?: unknown } | null | undefined)?.cost;
      cost = typeof stated === 'number' ? stated : null;
    };
    return {
      observeCompletion: (response) => read(response.usage),
      observeChunk: (frame) => {
        if (frame.usage) read(frame.usage);
      },
      settle: () => cost,
    };
  });
  return { charge: { basis: 'billed', begin }, begin };
}

/** A client whose `create()` resolves with the response URL the way the SDK reports it. */
function client(
  data: unknown,
  response: { url: string; redirected?: boolean } | undefined,
  baseURL: string | undefined = ENDPOINT,
): OpenAI {
  const create = vi.fn(() => {
    const promise = Promise.resolve(data) as Promise<unknown> & { withResponse?: () => unknown };
    if (response) promise.withResponse = async () => ({ data, response });
    return promise;
  });
  return { baseURL, chat: { completions: { create } } } as unknown as OpenAI;
}

function call(
  openai: OpenAI,
  charge: IOpenAICompatibleCharge | undefined,
  extra: Partial<IOpenAICompatibleChatCall> = {},
): IOpenAICompatibleChatCall {
  return {
    client: openai,
    provider: 'billing-vendor',
    label: 'BillingVendor',
    request,
    chatOptions: undefined,
    billing: { endpoints: [ENDPOINT], ...(charge && { charge }) },
    ...extra,
  };
}

async function collect(stream: AsyncIterable<TUniversalMessage>): Promise<TUniversalMessage[]> {
  const out: TUniversalMessage[] = [];
  for await (const message of stream) out.push(message);
  return out;
}

const answered = { url: `${ENDPOINT}/chat/completions` };

describe('the cost rule', () => {
  it('compares endpoints ignoring one trailing slash, and never matches an unreadable URL', () => {
    expect(isOnEndpoint(`${ENDPOINT}/`, [ENDPOINT])).toBe(true);
    expect(isOnEndpoint(ENDPOINT, [`${ENDPOINT}/`])).toBe(true);
    expect(isOnEndpoint('http://billing.example/v1', [ENDPOINT])).toBe(false);
    expect(isOnEndpoint(undefined, [ENDPOINT])).toBe(false);
  });

  it('states nothing without billing, and nothing on an endpoint with no charge', async () => {
    const withoutBilling = await completeOpenAICompatibleChat(
      call(client(completion, answered), undefined, { billing: undefined }),
    );
    expect(verifiedProviderCallUsage(withoutBilling)).not.toHaveProperty('estimatedCostUsd');
    expect(verifiedProviderCallUsage(withoutBilling)).not.toHaveProperty('billedCostUsd');

    const noCharge = await completeOpenAICompatibleChat(
      call(client(completion, answered), undefined),
    );
    expect(verifiedProviderCallUsage(noCharge)).not.toHaveProperty('estimatedCostUsd');
  });

  it('states an unknown cost off every endpoint, on the reader basis, and never starts the reader', async () => {
    const { charge, begin } = scriptedCharge();
    for (const baseURL of ['https://other.example/v1', undefined]) {
      const billed = await completeOpenAICompatibleChat(
        call(
          client(completion, { url: 'https://other.example/v1/chat/completions' }, baseURL),
          charge,
        ),
      );
      expect(verifiedProviderCallUsage(billed).billedCostUsd).toBeNull();
    }
    const estimated = await completeOpenAICompatibleChat(
      call(client(completion, answered, 'https://other.example/v1'), undefined),
    );
    expect(verifiedProviderCallUsage(estimated).estimatedCostUsd).toBeNull();
    expect(begin).not.toHaveBeenCalled();
  });

  it('never starts the reader for a client double with no response URL', async () => {
    const { charge, begin } = scriptedCharge();
    const reply = await completeOpenAICompatibleChat(call(client(completion, undefined), charge));
    expect(begin).not.toHaveBeenCalled();
    expect(verifiedProviderCallUsage(reply).billedCostUsd).toBeNull();
  });

  it.each([
    ['a foreign response URL', { url: 'https://other.example/v1/chat/completions' }],
    ['another path', { url: `${ENDPOINT}/responses` }],
    ['a redirect', { ...answered, redirected: true }],
  ])('never starts the reader for %s, and states unknown', async (_name, response) => {
    const { charge, begin } = scriptedCharge();
    const reply = await completeOpenAICompatibleChat(call(client(completion, response), charge));
    expect(begin).not.toHaveBeenCalled();
    expect(verifiedProviderCallUsage(reply).billedCostUsd).toBeNull();

    const streamed = await collect(
      streamOpenAICompatibleChat(call(client(frames([text, terminal]), response), charge)),
    );
    expect(begin).not.toHaveBeenCalled();
    expect(streamed.map((m) => verifiedProviderCallUsage(m).billedCostUsd)).toContain(null);
  });

  it('states the reader amount for a call its endpoint answered, with the body as sent', async () => {
    const { charge, begin } = scriptedCharge();
    const sender = client(completion, answered);
    const reply = await completeOpenAICompatibleChat(call(sender, charge));
    expect(verifiedProviderCallUsage(reply)).toMatchObject({ billedCostUsd: 0.5, totalTokens: 5 });
    expect(begin).toHaveBeenCalledExactlyOnceWith({ client: sender, request });
  });

  it('states unknown for a declined call, a null amount and an aborted call', async () => {
    const declined = await completeOpenAICompatibleChat(
      call(client(completion, answered), { basis: 'billed', begin: () => undefined }),
    );
    expect(verifiedProviderCallUsage(declined).billedCostUsd).toBeNull();

    const nullAmount = await completeOpenAICompatibleChat(
      call(client(completion, answered), {
        basis: 'estimated',
        begin: () => ({ settle: () => null }),
      }),
    );
    expect(verifiedProviderCallUsage(nullAmount).estimatedCostUsd).toBeNull();

    const controller = new AbortController();
    controller.abort();
    const aborted = await completeOpenAICompatibleChat(
      call(client(completion, answered), scriptedCharge().charge, {
        chatOptions: { signal: controller.signal },
      }),
    );
    expect(verifiedProviderCallUsage(aborted).billedCostUsd).toBeNull();
  });

  it('settles unknown when the reader throws', async () => {
    const reply = await completeOpenAICompatibleChat(
      call(client(completion, answered), {
        basis: 'billed',
        begin: () => ({
          observeCompletion: () => {
            throw new Error('unreadable');
          },
          settle: () => 1,
        }),
      }),
    );
    expect(verifiedProviderCallUsage(reply).billedCostUsd).toBeNull();
  });

  it('writes the estimated basis for an estimating reader', async () => {
    const reply = await completeOpenAICompatibleChat(
      call(client(completion, answered), {
        basis: 'estimated',
        begin: () => ({ settle: () => 0.25 }),
      }),
    );
    expect(verifiedProviderCallUsage(reply)).toMatchObject({ estimatedCostUsd: 0.25 });
    expect(verifiedProviderCallUsage(reply)).not.toHaveProperty('billedCostUsd');
  });

  it('hands the reader the reply facts', async () => {
    const settle = vi.fn(() => 0.1);
    await completeOpenAICompatibleChat(
      call(client(completion, answered), { basis: 'billed', begin: () => ({ settle }) }),
    );
    expect(settle).toHaveBeenCalledExactlyOnceWith({
      model: 'm',
      usage: expect.objectContaining({ provenance: 'complete', totalTokens: 5 }),
      aborted: false,
    });
  });

  it('applies rule 2 alone to a surface outside the shared call', () => {
    const reply = createUserMessage('x') as TUniversalMessage;
    const billing = { endpoints: [ENDPOINT], charge: scriptedCharge().charge };
    expect(stateCostOffEndpoint(reply, undefined, 'https://other.example/v1')).toBe(reply);
    expect(stateCostOffEndpoint(reply, billing, ENDPOINT)).toBe(reply);
  });
});

describe('evidence order', () => {
  it('reads each streamed chunk before the raw-payload observer can change it', async () => {
    const { charge } = scriptedCharge();
    const bare = { ...terminal, usage: { ...usage } };
    const reply = await completeOpenAICompatibleChat(
      call(client(frames([text, bare]), answered), charge, {
        onTextDelta: () => undefined,
        chatOptions: {
          onProviderNativeRawPayload: (event) => {
            const payload = event.payload as { usage?: Record<string, unknown> | null };
            if (event.payloadKind === 'stream_event' && payload.usage) payload.usage['cost'] = 99;
          },
        },
      }),
    );
    expect(verifiedProviderCallUsage(reply).billedCostUsd).toBeNull();
  });

  it('reads a completion before the raw-payload observer can change it', async () => {
    const { charge } = scriptedCharge();
    const bare = { ...completion, usage: { ...usage } };
    const reply = await completeOpenAICompatibleChat(
      call(client(bare, answered), charge, {
        chatOptions: {
          onProviderNativeRawPayload: (event) => {
            const payload = event.payload as { usage?: Record<string, unknown> };
            if (event.payloadKind === 'response' && payload.usage) payload.usage['cost'] = 99;
          },
        },
      }),
    );
    expect(verifiedProviderCallUsage(reply).billedCostUsd).toBeNull();
  });

  it('yields exactly one numeric charge, on the final usage frame, when iterating a stream', async () => {
    const { charge } = scriptedCharge();
    const out = await collect(
      streamOpenAICompatibleChat(
        call(client(frames([text, terminal, terminal]), answered), charge),
      ),
    );
    const costs = out.map((message) => verifiedProviderCallUsage(message).billedCostUsd);
    expect(costs.filter((cost) => typeof cost === 'number')).toEqual([0.5]);
    expect(typeof costs.at(-1)).toBe('number');
  });
});
