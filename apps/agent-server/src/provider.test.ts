import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readConfig } from './config.js';
import { bindings } from './executor.js';
import { providerFactory } from './provider.js';
import { answer, env, hosted } from './stand-in.js';
import { supply } from './supply.js';

describe('the model provider', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['agent.turn@1', 'agent.run@1'])(
    'records what the hosted server was charged for %s beside its tokens',
    async (capability) => {
      // A charge counts only from the address that was called, which a made-up response does not carry.
      const fetched = vi.fn(async (url: unknown, init?: RequestInit) =>
        Object.defineProperty(answer(init), 'url', { value: String(url) }),
      );
      vi.stubGlobal('fetch', fetched);
      const config = hosted();
      const { executor } = bindings(config).find((one) => one.executor.capability === capability)!;
      const request = {
        input: 'hi',
        model: config.defaultModel,
        tools: [],
        mcpServers: [],
        connections: [],
        maxModelCalls: 2,
      };
      const outcome = await executor.execute(request as never, new AbortController().signal, {
        report: async () => true,
        spending: async () => undefined,
      } as never);

      expect(fetched).toHaveBeenCalledOnce();
      // The one company the privacy policy names answers, and is asked to keep nothing.
      expect(JSON.parse(String(fetched.mock.calls[0]?.[1]?.body))).toMatchObject({
        model: expect.stringMatching(/^anthropic\//),
        providerOptions: { gateway: { only: ['anthropic'], zeroDataRetention: true } },
      });
      expect(outcome).toMatchObject({ result: { output: 'ok' } });
      expect(outcome.usage).toEqual({
        units: 15,
        detail: {
          modelCalls: 1,
          promptTokens: 12,
          completionTokens: 3,
          chargeMicroUsd: 38,
          ...(config.defaultModel === supply.catalog.model
            ? { modelCall: 1, input: 12, output: 3 }
            : { unverifiedCalls: 1 }),
        },
        status: 'reported',
      });
    },
  );

  it('states the limits of every model the hosted server offers', () => {
    const config = hosted();
    const create = providerFactory(config);
    expect(config.models).not.toEqual([]);
    for (const model of config.models)
      expect(create?.(model).modelLimits?.(model)).toEqual({
        contextWindow: expect.any(Number),
        maxOutput: expect.any(Number),
      });
  });

  it('stops the server at start for a provider or an option it does not know', () => {
    expect(() => bindings(readConfig({ ...env, ROBOTA_SERVER_PROVIDER: 'nonsense' }))).toThrow(
      /Unknown provider: nonsense/,
    );
    const options = JSON.stringify({ models: { 'vendor/model-1': { window: 1 } } });
    expect(() => bindings(readConfig({ ...env, ROBOTA_SERVER_PROVIDER_OPTIONS: options }))).toThrow(
      /window/,
    );
  });

  it('builds no provider without a key', () => {
    const config = readConfig({ ...env, ROBOTA_SERVER_PROVIDER_API_KEY: '' });
    expect(providerFactory(config)).toBeUndefined();
  });
});

describe('a model that says nothing', () => {
  const SILENCE_MS = 150;
  const ANSWER_MS = 1_500;
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const chunk = (delta: object, finish_reason: string | null = null): string =>
    `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'vendor/model-1', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;

  /** One call the service was asked, which it answers only as far as the test says. */
  interface ICall {
    signal: AbortSignal;
    refuse(status: number, headers: Record<string, string>): void;
    /** Begins an answer; settles once the server reads it. */
    open(): Promise<void>;
    /** Sends a part of the answer; settles once the server has dealt with it and reads on. */
    say(part: string): Promise<void>;
    end(): void;
  }

  function event<T = void>() {
    let happen!: (value: T) => void;
    const happened = new Promise<T>((resolve) => (happen = resolve));
    return { happen, happened };
  }

  /** The test's end of a call and the server's; giving the call up fails whatever still waits at either. */
  function callOf(signal: AbortSignal): { call: ICall; response: Promise<Response> } {
    const encoder = new TextEncoder();
    const answered = event<Response>();
    let body!: ReadableStreamDefaultController<Uint8Array>;
    let wanted = event();
    // Nothing is asked for ahead, so each pull says that all sent so far has been dealt with.
    const stream = new ReadableStream<Uint8Array>(
      { start: (controller) => void (body = controller), pull: () => wanted.happen() },
      { highWaterMark: 0 },
    );
    const givenUp = new Promise<never>((_resolve, reject) =>
      signal.addEventListener('abort', () => {
        body.error(signal.reason);
        reject(signal.reason);
      }),
    );
    const call: ICall = {
      signal,
      refuse: (status, headers) => answered.happen(new Response(null, { status, headers })),
      open: () => {
        const headers = { 'content-type': 'text/event-stream' };
        answered.happen(new Response(stream, { headers }));
        return Promise.race([wanted.happened, givenUp]);
      },
      say: async (part) => {
        wanted = event();
        body.enqueue(encoder.encode(part));
        // The provider yields through a timer of no length after each part.
        await vi.advanceTimersByTimeAsync(0);
        await Promise.race([wanted.happened, givenUp]);
      },
      end: () => {
        body.enqueue(encoder.encode('data: [DONE]\n\n'));
        body.close();
      },
    };
    return { call, response: Promise.race([answered.happened, givenUp]) };
  }

  /** Runs a capability on a service whose calls the test answers, on a clock that only the test moves. */
  function run(capability: string) {
    const asked: ReturnType<typeof event<ICall>>[] = [];
    const nth = (index: number) => (asked[index] ??= event<ICall>());
    let taken = 0;
    let calls = 0;
    vi.stubGlobal('fetch', (_url: unknown, init: { signal: AbortSignal }) => {
      const { call, response } = callOf(init.signal);
      nth(calls++).happen(call);
      return response;
    });
    const config = readConfig(env);
    const { executor } = bindings(config, { silenceMs: SILENCE_MS, answerMs: ANSWER_MS }).find(
      (one) => one.executor.capability === capability,
    )!;
    const request = {
      input: 'hi',
      model: config.defaultModel,
      tools: [],
      mcpServers: [],
      connections: [],
      maxModelCalls: 2,
    };
    const outcome = executor
      .execute(request as never, new AbortController().signal, {
        report: async () => true,
        spending: async () => undefined,
      } as never)
      .catch((error: unknown) => error);
    return {
      calls: () => calls,
      /** The next call, or the failure to make it: the run ended instead. */
      asked: () =>
        Promise.race([
          nth(taken++).happened,
          outcome.then((ended) => {
            throw new Error(`The run ended without a call: ${JSON.stringify(ended)}`);
          }),
        ]),
      /** What the run ended with, or the failure to end: it made one more call instead. */
      ended: () =>
        Promise.race([
          outcome,
          nth(taken).happened.then(() => {
            throw new Error('The run made one more call');
          }),
        ]),
    };
  }

  /** Moves the clock to the moment the call is given up, and shows that it is not a millisecond earlier. */
  function givenUpAfter(ms: number, { signal }: ICall): void {
    vi.advanceTimersByTime(ms - 1);
    expect(signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(signal.aborted).toBe(true);
  }

  it.each([
    ['agent.run@1', 'agent.run/model-network', 'no answer', () => undefined],
    ['agent.turn@1', 'agent.turn/model-network', 'no answer', () => undefined],
    [
      'agent.run@1',
      'agent.run/model-network',
      'only a sign that it is open',
      async (call: ICall) => {
        await call.open();
        await call.say(': waiting\n\n');
      },
    ],
  ])(
    'is asked once more and then ends %s with %s, after %s',
    async (capability, reason, _what, respond) => {
      const { asked, ended, calls } = run(capability);
      for (let time = 1; time <= 2; time += 1) {
        const call = await asked();
        // As late as can be, so that a sign taken for a part of an answer would give it more time.
        vi.advanceTimersByTime(SILENCE_MS - 1);
        await respond(call);
        givenUpAfter(1, call);
      }
      expect(await ended()).toMatchObject({ code: 'failed', reason });
      expect(calls()).toBe(2);
    },
  );

  it('is not waited for longer because the service asks to be called again later', async () => {
    const RETRY_AFTER_S = 5;
    const { asked, ended, calls } = run('agent.run@1');
    const slept = vi.spyOn(globalThis, 'setTimeout');
    for (let time = 1; time <= 2; time += 1) {
      const call = await asked();
      call.refuse(503, { 'retry-after': `${RETRY_AFTER_S}` });
      await vi.advanceTimersByTimeAsync(0);
      expect(slept).toHaveBeenLastCalledWith(expect.any(Function), RETRY_AFTER_S * 1_000);
      givenUpAfter(SILENCE_MS, call);
    }
    expect(await ended()).toMatchObject({ code: 'failed', reason: 'agent.run/model-network' });
    // The client library wakes to a call that was given up, and leaves it at that.
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_S * 1_000);
    expect(calls()).toBe(2);
  });

  it('is forgiven once when it answers the second time', async () => {
    const { asked, ended, calls } = run('agent.run@1');
    givenUpAfter(SILENCE_MS, await asked());
    const call = await asked();
    await call.open();
    await call.say(chunk({ content: 'ok' }, 'stop'));
    call.end();
    expect(await ended()).toMatchObject({ result: { output: 'ok' } });
    expect(calls()).toBe(2);
  });

  it('is not one whose long answer is still coming in, in words or in a tool call', async () => {
    const { asked, ended, calls } = run('agent.run@1');
    const call = await asked();
    await call.open();
    for (const word of ['0', '1', '2', '3']) {
      vi.advanceTimersByTime(SILENCE_MS - 1);
      await call.say(chunk({ content: word }));
      vi.advanceTimersByTime(SILENCE_MS - 1);
      await call.say(chunk({ role: 'assistant' }));
    }
    await call.say(chunk({}, 'stop'));
    call.end();
    expect(await ended()).toMatchObject({ result: { output: '0123' } });
    expect(calls()).toBe(1);
  });

  it('does not hold a run by sending a little at a time without end', async () => {
    const { asked, ended, calls } = run('agent.run@1');
    const call = await asked();
    await call.open();
    const pause = SILENCE_MS / 2;
    for (let left = ANSWER_MS; left > pause; left -= pause) {
      await call.say(chunk({ content: '.' }));
      vi.advanceTimersByTime(pause);
    }
    await call.say(chunk({ content: '.' }));
    givenUpAfter(pause, call);
    expect(await ended()).toMatchObject({ code: 'failed', reason: 'agent.run/model-network' });
    expect(calls()).toBe(1);
  });

  it('is not asked again when it stops in the middle of its answer', async () => {
    const { asked, ended, calls } = run('agent.run@1');
    const call = await asked();
    await call.open();
    vi.advanceTimersByTime(SILENCE_MS - 1);
    await call.say(chunk({ content: 'half of' }));
    givenUpAfter(SILENCE_MS, call);
    expect(await ended()).toMatchObject({ code: 'failed', reason: 'agent.run/model-network' });
    expect(calls()).toBe(1);
  });
});
