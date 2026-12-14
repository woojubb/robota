import { describe, expect, it, vi } from 'vitest';

import { isOnEndpoint } from './call-billing';
import { completeOpenAICompatibleChat, streamOpenAICompatibleChat } from './chat-call';

import type { IOpenAICompatibleCharge, IOpenAICompatibleChargeObserver } from './call-billing';
import type { IOpenAICompatibleChatCall } from './chat-call';
import type { IChatOptions, IProviderCallStatement } from '@robota-sdk/agent-core';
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

/** What one call states, and the reply it returned: exactly one statement per call. */
async function complete(
  chatCall: IOpenAICompatibleChatCall,
  chatOptions: IChatOptions = {},
): Promise<{ statement: IProviderCallStatement; reply: object }> {
  const states: IProviderCallStatement[] = [];
  const reply = await completeOpenAICompatibleChat({
    ...chatCall,
    chatOptions: { ...chatCall.chatOptions, ...chatOptions, onSettlement: (s) => states.push(s) },
  });
  expect(states).toHaveLength(1);
  return { statement: states[0]!, reply };
}

async function streamed(
  chatCall: IOpenAICompatibleChatCall,
  chatOptions: IChatOptions = {},
): Promise<{ statement: IProviderCallStatement; frames: object[] }> {
  const states: IProviderCallStatement[] = [];
  const out: object[] = [];
  for await (const frame of streamOpenAICompatibleChat({
    ...chatCall,
    chatOptions: { ...chatCall.chatOptions, ...chatOptions, onSettlement: (s) => states.push(s) },
  })) {
    out.push(frame);
  }
  expect(states).toHaveLength(1);
  return { statement: states[0]!, frames: out };
}

const answered = { url: `${ENDPOINT}/chat/completions` };
const unverified = { status: 'unknown', reason: 'unverified-endpoint' };
const chargeUnavailable = { status: 'unknown', reason: 'charge-unavailable' };

describe('the cost rule', () => {
  it('compares endpoints ignoring one trailing slash, and never matches an unreadable URL', () => {
    expect(isOnEndpoint(`${ENDPOINT}/`, [ENDPOINT])).toBe(true);
    expect(isOnEndpoint(ENDPOINT, [`${ENDPOINT}/`])).toBe(true);
    expect(isOnEndpoint('http://billing.example/v1', [ENDPOINT])).toBe(false);
    expect(isOnEndpoint(undefined, [ENDPOINT])).toBe(false);
  });

  it('states no-rate without billing and without an estimate, and the estimate when there is one', async () => {
    const withoutBilling = await complete(
      call(client(completion, answered), undefined, { billing: undefined }),
    );
    expect(withoutBilling.statement.cost).toEqual({ status: 'unknown', reason: 'no-rate' });

    const estimate = vi.fn(() => ({ status: 'estimated', amountMicroUsd: 7 }) as const);
    const estimated = await complete(
      call(client(completion, answered), undefined, { billing: undefined, estimate }),
    );
    expect(estimated.statement.cost).toEqual({ status: 'estimated', amountMicroUsd: 7 });
    expect(estimate).toHaveBeenCalledExactlyOnceWith({
      model: 'm',
      usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5 },
    });
  });

  it('states no-rate on an endpoint with no charge reader', async () => {
    const { statement } = await complete(call(client(completion, answered), undefined));
    expect(statement.cost).toEqual({ status: 'unknown', reason: 'no-rate' });
  });

  it('states unverified-endpoint off every endpoint and never starts the reader', async () => {
    const { charge, begin } = scriptedCharge();
    for (const baseURL of ['https://other.example/v1', undefined]) {
      const billed = await complete(
        call(
          client(completion, { url: 'https://other.example/v1/chat/completions' }, baseURL),
          charge,
        ),
      );
      expect(billed.statement.cost).toEqual(unverified);
    }
    const noReader = await complete(
      call(client(completion, answered, 'https://other.example/v1'), undefined),
    );
    expect(noReader.statement.cost).toEqual(unverified);
    expect(begin).not.toHaveBeenCalled();
  });

  it('never starts the reader for a client double with no response URL', async () => {
    const { charge, begin } = scriptedCharge();
    const { statement } = await complete(call(client(completion, undefined), charge));
    expect(begin).not.toHaveBeenCalled();
    expect(statement.cost).toEqual(unverified);
  });

  it.each([
    ['a foreign response URL', { url: 'https://other.example/v1/chat/completions' }],
    ['another path', { url: `${ENDPOINT}/responses` }],
    ['a redirect', { ...answered, redirected: true }],
  ])('never starts the reader for %s, and states unverified-endpoint', async (_name, response) => {
    const { charge, begin } = scriptedCharge();
    const { statement } = await complete(call(client(completion, response), charge));
    expect(begin).not.toHaveBeenCalled();
    expect(statement.cost).toEqual(unverified);

    const stream = await streamed(call(client(frames([text, terminal]), response), charge));
    expect(begin).not.toHaveBeenCalled();
    expect(stream.statement.cost).toEqual(unverified);
  });

  it('states the reader amount for a call its endpoint answered, with the body as sent', async () => {
    const { charge, begin } = scriptedCharge();
    const { statement } = await complete(call(client(completion, answered), charge));
    expect(statement.cost).toEqual({ status: 'billed', amountMicroUsd: 500_000 });
    expect(statement.usage).toEqual({ promptTokens: 2, completionTokens: 3, totalTokens: 5 });
    expect(begin).toHaveBeenCalledExactlyOnceWith({ request });
  });

  it('states charge-unavailable for a declined call, a null amount and an aborted call of a billed reader', async () => {
    const declined = await complete(
      call(client(completion, answered), { basis: 'billed', begin: () => undefined }),
    );
    expect(declined.statement.cost).toEqual(chargeUnavailable);

    const nullAmount = await complete(
      call(client(completion, answered), {
        basis: 'billed',
        begin: () => ({ settle: () => null }),
      }),
    );
    expect(nullAmount.statement.cost).toEqual(chargeUnavailable);

    const controller = new AbortController();
    controller.abort();
    const aborted = await complete(
      call(client(completion, answered), scriptedCharge().charge, {
        chatOptions: { signal: controller.signal },
      }),
    );
    expect(aborted.statement.cost).toEqual(chargeUnavailable);
  });

  it('states no-rate for an estimating reader that declines, and charge-unavailable when it was aborted', async () => {
    const declined = await complete(
      call(client(completion, answered), {
        basis: 'estimated',
        begin: () => ({ settle: () => null }),
      }),
    );
    expect(declined.statement.cost).toEqual({ status: 'unknown', reason: 'no-rate' });

    const controller = new AbortController();
    controller.abort();
    const aborted = await complete(
      call(
        client(completion, answered),
        { basis: 'estimated', begin: () => ({ settle: () => 0.25 }) },
        { chatOptions: { signal: controller.signal } },
      ),
    );
    expect(aborted.statement.cost).toEqual(chargeUnavailable);
  });

  it('states unknown when the reader throws', async () => {
    const throwing = await complete(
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
    expect(throwing.statement.cost).toEqual(chargeUnavailable);

    const settleThrows = await complete(
      call(client(completion, answered), {
        basis: 'billed',
        begin: () => ({
          settle: () => {
            throw new Error('unreadable');
          },
        }),
      }),
    );
    expect(settleThrows.statement.cost).toEqual(chargeUnavailable);
  });

  it('states an amount outside what a cost can be as unavailable', async () => {
    const { statement } = await complete(
      call(client(completion, answered), { basis: 'billed', begin: () => ({ settle: () => -1 }) }),
    );
    expect(statement.cost).toEqual(chargeUnavailable);
  });

  it('writes the estimated basis for an estimating reader', async () => {
    const { statement } = await complete(
      call(client(completion, answered), {
        basis: 'estimated',
        begin: () => ({ settle: () => 0.25 }),
      }),
    );
    expect(statement.cost).toEqual({ status: 'estimated', amountMicroUsd: 250_000 });
  });

  it('hands the reader the reply facts, read by the usage rule', async () => {
    const settle = vi.fn(() => 0.1);
    await complete(
      call(client(completion, answered), { basis: 'billed', begin: () => ({ settle }) }),
    );
    expect(settle).toHaveBeenCalledExactlyOnceWith({
      model: 'm',
      usage: expect.objectContaining({ provenance: 'complete', totalTokens: 5 }),
      aborted: false,
    });
  });
});

describe('the statement', () => {
  it('states once from chat and once from chatStream, and the replies carry no usage', async () => {
    const { charge } = scriptedCharge();
    const chat = await complete(call(client(completion, answered), charge));
    expect(chat.reply).not.toHaveProperty('usage');
    expect(JSON.stringify(chat.reply)).not.toMatch(/usageProvenance|providerRequestId/u);

    const stream = await streamed(call(client(frames([text, terminal]), answered), charge));
    expect(stream.statement.cost).toEqual({ status: 'billed', amountMicroUsd: 500_000 });
    for (const frame of stream.frames) {
      expect(frame).not.toHaveProperty('usage');
      expect(JSON.stringify(frame)).not.toMatch(/usageProvenance|providerRequestId/u);
    }
    expect(stream.frames).toHaveLength(1);
  });

  it('states a total that disagrees with its parts raw', async () => {
    const skewed = {
      ...completion,
      usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 9 },
    };
    const { statement } = await complete(call(client(skewed, answered), undefined));
    expect(statement.usage).toEqual({ promptTokens: 2, completionTokens: 3, totalTokens: 9 });
  });

  it('keeps a missing total missing and a reported cache read', async () => {
    const partial = {
      ...completion,
      usage: {
        prompt_tokens: 4,
        completion_tokens: 3,
        prompt_tokens_details: { cached_tokens: 1 },
      },
    };
    const { statement } = await complete(call(client(partial, answered), undefined));
    expect(statement.usage).toEqual({ promptTokens: 4, completionTokens: 3, cacheReadTokens: 1 });
  });

  it('states no usage key when the wire carries none', async () => {
    const bare = { ...completion, usage: undefined };
    const { statement } = await complete(call(client(bare, answered), undefined));
    expect(statement).not.toHaveProperty('usage');
  });

  it('puts the request id the endpoint gave on the statement', async () => {
    const withId = (data: unknown) => {
      const create = vi.fn(() => {
        const promise = Promise.resolve(data) as Promise<unknown> & {
          withResponse?: () => unknown;
        };
        promise.withResponse = async () => ({ data, request_id: 'req_1', response: answered });
        return promise;
      });
      return { baseURL: ENDPOINT, chat: { completions: { create } } } as unknown as OpenAI;
    };
    const chat = await complete(call(withId(completion), undefined));
    expect(chat.statement.requestId).toBe('req_1');
    const stream = await streamed(call(withId(frames([text, terminal])), undefined));
    expect(stream.statement.requestId).toBe('req_1');
  });

  it('states a stream aborted mid-way as incomplete', async () => {
    const controller = new AbortController();
    async function* endless(): AsyncGenerator<unknown> {
      yield text;
      controller.abort();
      yield terminal;
    }
    const { statement } = await streamed(call(client(endless(), answered), undefined), {
      signal: controller.signal,
    });
    expect(statement.usage).toMatchObject({ incomplete: true });

    const aborted = await streamed(
      call(client(frames([text, terminal]), answered), scriptedCharge().charge),
      { signal: AbortSignal.abort() },
    );
    expect(aborted.statement.cost).toEqual(chargeUnavailable);
  });

  it('states an aborted call that saw usage with the incomplete flag', async () => {
    const controller = new AbortController();
    controller.abort();
    const { statement } = await complete(call(client(completion, answered), undefined), {
      signal: controller.signal,
    });
    expect(statement.usage).toEqual({
      promptTokens: 2,
      completionTokens: 3,
      totalTokens: 5,
      incomplete: true,
    });
  });

  it('states nothing for a call that throws', async () => {
    const states: IProviderCallStatement[] = [];
    const failing = {
      baseURL: ENDPOINT,
      chat: { completions: { create: vi.fn().mockRejectedValue(new Error('boom')) } },
    } as unknown as OpenAI;
    await expect(
      completeOpenAICompatibleChat({
        ...call(failing, undefined),
        chatOptions: { onSettlement: (s) => states.push(s) },
      }),
    ).rejects.toThrow();
    expect(states).toEqual([]);
  });
});

describe('evidence order', () => {
  it('reads each streamed chunk before the raw-payload observer can change it', async () => {
    const { charge } = scriptedCharge();
    const bare = { ...terminal, usage: { ...usage } };
    const { statement } = await complete(call(client(frames([text, bare]), answered), charge), {
      onTextDelta: () => undefined,
      onProviderNativeRawPayload: (event) => {
        const payload = event.payload as { usage?: Record<string, unknown> | null };
        if (event.payloadKind === 'stream_event' && payload.usage) payload.usage['cost'] = 99;
      },
    });
    expect(statement.cost).toEqual(chargeUnavailable);
  });

  it('reads a completion before the raw-payload observer can change it', async () => {
    const { charge } = scriptedCharge();
    const bare = { ...completion, usage: { ...usage } };
    const { statement } = await complete(call(client(bare, answered), charge), {
      onProviderNativeRawPayload: (event) => {
        const payload = event.payload as { usage?: Record<string, unknown> };
        if (event.payloadKind === 'response' && payload.usage) payload.usage['cost'] = 99;
      },
    });
    expect(statement.cost).toEqual(chargeUnavailable);
  });

  it('states one charge for a stream that repeats its terminal usage', async () => {
    const { charge } = scriptedCharge();
    const { statement } = await streamed(
      call(client(frames([text, terminal, terminal]), answered), charge),
    );
    expect(statement.cost).toEqual({ status: 'billed', amountMicroUsd: 500_000 });
  });
});
