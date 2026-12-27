import {
  toProviderError,
  type IAIProvider,
  type IChatOptions,
  type TUniversalMessage,
} from '@robota-sdk/agent-core';
import {
  UNKNOWN_USAGE,
  createStandaloneHost,
  memberDailyCap,
  type IExecutionContext,
  type IStandaloneHostOptions,
  type IUsage,
} from '@robota-sdk/agent-platform';
import { PlatformClient } from '@robota-sdk/agent-platform/client';
import { describe, expect, it, vi } from 'vitest';

import {
  MAX_CONVERSATION_CHARS,
  runAgentSegment,
  type IModelReply,
  type TLoopMessage,
} from '../agent-loop.js';
import { RobotaAgentRun, RobotaAgentTurn, agentRun, type IAgentRunRunRequest } from '../index.js';
import type { IHostedTools } from '../mcp-tools.js';

const signal = new AbortController().signal;
const spent = (units: number): IUsage => ({ units, detail: {}, status: 'reported' });
const request = (over: Partial<IAgentRunRunRequest> = {}): IAgentRunRunRequest => ({
  input: 'Find mugs',
  model: 'a',
  tools: [],
  mcpServers: [],
  connections: [],
  maxModelCalls: 24,
  ...over,
});

function context(overrides: Partial<IExecutionContext> = {}) {
  const steps: { type: string; text?: string }[] = [];
  const noted: number[] = [];
  const value: IExecutionContext = {
    run: { projectId: 'p_test', runId: 'run-limits' },
    connection: async () => undefined,
    saveConnectionSecrets: async () => false,
    claimConnectionRenewal: async () => true,
    flagConnection: async () => undefined,
    spending: async (usage) => void noted.push(usage.units),
    report: async (batch) => (steps.push(...(batch as typeof steps)), true),
    ...overrides,
  };
  return { steps, noted, value };
}

/** A server the executor calls itself, whose one tool returns `text`. */
const hosted = (text: string): IHostedTools => ({
  tools: [
    {
      name: 'shop__lookup',
      server: 'shop',
      toolName: 'lookup',
      destination: 'shop-endpoint',
      description: 'Look up',
      parameters: { type: 'object' },
      requireApproval: false,
    },
  ],
  call: async () => ({ text, isError: false }),
  close: async () => undefined,
});

/** A model that calls the hosted tool every time it may, and keeps what it was sent. */
function insatiable(usage: IUsage) {
  const prompts: TLoopMessage[][] = [];
  const call = async (messages: TLoopMessage[]): Promise<IModelReply> => {
    prompts.push(structuredClone(messages));
    const id = `c${prompts.length}`;
    return {
      content: `Look ${prompts.length}.`,
      toolCalls: [{ id, name: 'shop__lookup', arguments: '{}' }],
      usage,
    };
  };
  return { prompts, call };
}

describe('what an agent run may use', () => {
  it('stops before a model call past its allowance, with its use and its work so far', async () => {
    const model = insatiable(spent(400));
    const run = context({ allowance: 2_000 });
    // Each look adds about 250 tokens to every prompt after it.
    const stopped = runAgentSegment(
      request(),
      run.value,
      model.call,
      signal,
      hosted('x'.repeat(1_000)),
    );
    await expect(stopped).rejects.toMatchObject({
      code: 'failed',
      reason: 'agent.run/unit-limit',
      message:
        'The run stopped before a model call that would use more units than its limits leave. Start a new run when they start anew, or give it less to read.',
      usage: { units: 1_200, status: 'reported' },
    });
    expect(model.prompts).toHaveLength(3);
    expect(run.steps.map((step) => step.type).slice(-3)).toEqual([
      'message',
      'tool_call',
      'tool_result',
    ]);
  });

  it('goes on to its bound on model calls when no limit leaves it an allowance', async () => {
    const model = insatiable(spent(1_000_000));
    const done = await runAgentSegment(
      request(),
      context().value,
      model.call,
      signal,
      hosted('mugs'),
    );
    expect(done).toMatchObject({ result: { modelCalls: 24 } });
  });

  it('counts the instructions and the tools, and a token for each character that is not ASCII', async () => {
    const run = async (over: Partial<IAgentRunRunRequest>, allowance: number) => {
      const call = vi.fn(async () => ({ content: 'ok', toolCalls: [], usage: spent(1) }));
      await runAgentSegment(request(over), context({ allowance }).value, call, signal).catch(
        (error: { reason?: string }) => expect(error.reason).toBe('agent.run/unit-limit'),
      );
      return call.mock.calls.length;
    };
    expect(await run({ input: 'a'.repeat(4_000) }, 1_200)).toBe(1);
    expect(await run({ input: '\uAC00'.repeat(4_000) }, 1_200)).toBe(0);
    expect(await run({ instructions: 'a'.repeat(8_000) }, 1_200)).toBe(0);
    const tool = { name: 'mine', description: 'a'.repeat(8_000), parameters: { type: 'object' } };
    expect(await run({ tools: [tool] }, 1_200)).toBe(0);
    expect(await run({}, 0)).toBe(0);
  });

  it('counts a call whose use nothing stated by what it was sent and what it wrote', async () => {
    const model = insatiable(UNKNOWN_USAGE);
    await expect(
      runAgentSegment(
        request(),
        context({ allowance: 2_000 }).value,
        model.call,
        signal,
        hosted('x'.repeat(1_000)),
      ),
    ).rejects.toMatchObject({ reason: 'agent.run/unit-limit', usage: { status: 'unknown' } });
    expect(model.prompts.length).toBeLessThan(6);
  });

  it('gives each segment its own allowance, and reports no use when it stops at once', async () => {
    const model = insatiable(spent(10));
    const state = {
      messages: [
        { role: 'user', content: 'Find mugs' },
        {
          role: 'assistant',
          content: 'Looking.',
          toolCalls: [{ id: 'c1', name: 'mine', arguments: '{}' }],
        },
      ],
      modelCalls: 1,
      pending: [],
    };
    await expect(
      runAgentSegment(
        request(),
        context({
          allowance: 50,
          state,
          answer: { toolResults: [{ toolCallId: 'c1', output: 'x'.repeat(4_000) }] },
        }).value,
        model.call,
        signal,
      ),
    ).rejects.toMatchObject({
      reason: 'agent.run/unit-limit',
      usage: { units: 0, detail: {}, status: 'reported' },
    });
    expect(model.prompts).toHaveLength(0);
  });

  it('stores the start of what a tool returned, bounded in the bytes it is written in', async () => {
    const shown = async (text: string) => {
      const run = context();
      const model = insatiable(spent(1));
      await runAgentSegment(
        request({ maxModelCalls: 2 }),
        run.value,
        model.call,
        signal,
        hosted(text),
      );
      const step = run.steps.find((entry) => entry.type === 'tool_result') as { output?: string };
      return { output: step.output ?? '', read: JSON.stringify(model.prompts[1]) };
    };
    const written = (text: string) => new TextEncoder().encode(JSON.stringify(text)).byteLength;
    expect((await shown('x'.repeat(4_000))).output).toBe('x'.repeat(4_000));
    expect((await shown('x'.repeat(5_000))).output).toBe(`${'x'.repeat(4_000)}…`);
    // Written as JSON, a control character takes six bytes and a Hangul syllable three.
    for (const character of ['\u0001', '\uAC00']) {
      const text = character.repeat(4_000);
      const { output, read } = await shown(text);
      expect(written(output)).toBeLessThanOrEqual(8_200);
      expect(output.length).toBeGreaterThan(1_300);
      expect(output.endsWith('…')).toBe(true);
      // The agent itself reads all of it.
      expect(read).toContain(JSON.stringify(text).slice(1, -1));
    }
  });

  it('keeps its conversation within its bound when it calls hosted tools itself', async () => {
    const model = insatiable(spent(1));
    const run = context();
    const stopped = await runAgentSegment(
      request(),
      run.value,
      model.call,
      signal,
      hosted('x'.repeat(32_000)),
    ).catch((error: unknown) => error);
    expect(stopped).toMatchObject({
      code: 'failed',
      reason: 'agent.run/conversation-too-large',
      usage: { units: model.prompts.length },
    });
    expect(model.prompts.length).toBeLessThan(24);
    for (const prompt of model.prompts)
      expect(JSON.stringify(prompt).length).toBeLessThanOrEqual(MAX_CONVERSATION_CHARS);
    expect(run.steps.filter((step) => step.type === 'tool_result')).toHaveLength(
      model.prompts.length,
    );
  });
});

/** A standalone host and its operator, on a clock that stays in one day of its limits. */
function operatedHost(options: Omit<IStandaloneHostOptions, 'operatorTokens' | 'clock'>) {
  const token = 'operator-token-for-tests';
  const host = createStandaloneHost({
    ...options,
    operatorTokens: [token],
    clock: () => new Date('2030-01-01T12:00:00.000Z'),
  });
  const operator = new PlatformClient({
    baseUrl: 'http://host.test',
    token,
    fetch: async (input, init) => host.fetch(new Request(input, init)),
  });
  return { host, operator };
}

/** What an HTTP answer of this status instead of a reply becomes in the provider's adapter. */
const answered = (status: number, type?: string): Error =>
  toProviderError(
    Object.assign(new Error('vendor words'), { status, ...(type ? { type } : {}) }),
    'stub',
    'chat',
  );
/** An error in the middle of a stream, which carries a kind but no status. */
const brokeOff = (): Error =>
  toProviderError(Object.assign(new Error('slow down'), { type: 'rate_limit_error' }), 'stub', 's');

describe('a model call that ends without a reply', () => {
  const PROMPT = 'a'.repeat(4_000);
  /** One segment of a run whose only call ends as `end` makes it, and what it counts. */
  async function ended(
    capability: 'agent.run' | 'agent.turn',
    end: (controller: AbortController) => Promise<never>,
    over: { maxOutputTokens?: number } = {},
  ) {
    const controller = new AbortController();
    const stub = provider('never');
    stub.chat = async () => end(controller);
    const { value, noted } = context();
    const createProvider = () => stub;
    const error = await (
      capability === 'agent.run'
        ? new RobotaAgentRun({ createProvider }).execute(
            request({ input: PROMPT, ...over }),
            controller.signal,
            value,
          )
        : new RobotaAgentTurn({ createProvider }).execute(
            { input: PROMPT, model: 'a', ...over },
            controller.signal,
            value,
          )
    ).then(
      () => undefined,
      (thrown: { code: string; usage?: IUsage }) => thrown,
    );
    return { code: error?.code, usage: error?.usage, noted };
  }
  const untilStopped = (signal: AbortSignal) =>
    new Promise<never>((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError'))),
    );
  /** The run is stopped while the model writes, once the call listens for that. */
  const stoppedMidway = (controller: AbortController) => {
    const reply = untilStopped(controller.signal);
    controller.abort();
    return reply;
  };

  describe.each(['agent.run', 'agent.turn'] as const)('in %s', (capability) => {
    it('counts its prompt and the most it could have written when the run was stopped', async () => {
      const { code, usage, noted } = await ended(capability, stoppedMidway, {
        maxOutputTokens: 2_000,
      });
      expect(code).toBe('cancelled');
      expect(usage).toMatchObject({ status: 'unknown', detail: { unstatedCharges: 1 } });
      expect(usage?.units).toBe(usage?.detail.estimatedUnits);
      // About a thousand tokens of prompt, and the bound the request set.
      expect(usage?.units).toBeGreaterThanOrEqual(3_000);
      expect(usage?.units).toBeLessThan(3_200);
      // The prompt was noted before it was sent, for when nothing is left to say it.
      expect(noted).toHaveLength(1);
      expect(noted[0]).toBeGreaterThanOrEqual(1_000);
      expect((await ended(capability, stoppedMidway)).usage?.units).toBeGreaterThan(2_000);
    });

    it.each([
      ['a lost connection', () => toProviderError(new TypeError('fetch failed'), 'stub', 'chat')],
      ['a stream that broke off', brokeOff],
      ['a server error', () => answered(500)],
      ['a request that timed out', () => answered(408)],
    ])('counts its prompt after %s, which may be charged', async (_what, error) => {
      const { code, usage } = await ended(capability, () => Promise.reject(error()));
      expect(code).toBe('failed');
      expect(usage?.units).toBeGreaterThanOrEqual(1_000);
      expect(usage?.units).toBeLessThan(1_200);
      expect(usage?.detail.estimatedUnits).toBe(usage?.units);
      expect(usage?.status).toBe('unknown');
    });

    it.each([
      [400, undefined],
      [401, undefined],
      [402, undefined],
      [404, 'model_not_found'],
      [413, undefined],
      [429, undefined],
    ])('counts nothing when the provider answered %i instead of a reply', async (status, type) => {
      const { code, usage } = await ended(capability, () => Promise.reject(answered(status, type)));
      expect(code).toBe('failed');
      expect(usage?.units).toBe(0);
      expect(usage?.detail.estimatedUnits).toBeUndefined();
    });
  });

  it('adds to what the calls before it stated, and notes the whole before each call', async () => {
    const run = context();
    let calls = 0;
    const call = async (): Promise<IModelReply> => {
      calls += 1;
      if (calls === 3) throw new Error('lost');
      return {
        content: null,
        toolCalls: [{ id: `c${calls}`, name: 'shop__lookup', arguments: '{}' }],
        usage: spent(400),
      };
    };
    const error = (await runAgentSegment(request(), run.value, call, signal, hosted('mugs')).catch(
      (thrown: unknown) => thrown,
    )) as { usage: IUsage };
    expect(error.usage.units).toBe(800 + (error.usage.detail.estimatedUnits ?? 0));
    expect(run.noted).toHaveLength(3);
    expect(run.noted[2]).toBe(error.usage.units);
    expect(run.noted[0]).toBeLessThan(400);
  });

  it('is not made when the run was stopped while its prompt was noted', async () => {
    const controller = new AbortController();
    const call = vi.fn();
    const run = context({ spending: async () => controller.abort() });
    await expect(
      runAgentSegment(request(), run.value, call, controller.signal),
    ).rejects.toMatchObject({ code: 'cancelled', usage: { units: 0 } });
    expect(call).not.toHaveBeenCalled();
  });

  it('uses up the day of who cancels run after run while the model writes', async () => {
    const stub = provider('never');
    let sent = 0;
    let entered: () => void = () => undefined;
    stub.chat = async (_messages, options) => {
      sent += 1;
      const reply = untilStopped(options?.signal as AbortSignal);
      entered();
      return reply;
    };
    const { host, operator } = operatedHost({
      capabilities: [
        agentRun({ models: ['a'], defaultModel: 'a', provider: { createProvider: () => stub } }),
      ],
      admission: memberDailyCap(200_000, { perAccount: 40_000 }),
      heartbeatMs: 10,
    });
    const { id: owner } = await host.accounts.create('ada@example.com', 'correct horse battery');
    const { id } = await host.directory.createProject('p', { dailyUnitLimit: 40_000 }, owner);
    const submission = {
      capability: 'agent.run@1',
      request: { input: '\uAC00'.repeat(10_000) },
    };
    const ends: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const runId = `run-again-${String(i).padStart(4, '0')}`;
      const writing = new Promise<void>((resolve) => (entered = resolve));
      const ended = operator.runInProject(id, runId, submission);
      await Promise.race([writing, ended]);
      await host.ledger.cancel(id, runId);
      const { status, error } = await ended;
      ends.push(error?.reason ?? status);
    }
    // Three calls of about 11,000 leave less than a fourth prompt, so no more are sent.
    const stopped = 'agent.run/unit-limit';
    expect(ends).toEqual(['cancelled', 'cancelled', 'cancelled', stopped, stopped, stopped]);
    expect(sent).toBe(3);
  });
});

/** A provider whose reply is `content`, ending for the reason it states where its adapter states it. */
function provider(content: string, metadata: Record<string, string> = {}): IAIProvider {
  return {
    name: 'stub',
    version: 'test',
    chat: async (_messages, options?: IChatOptions): Promise<TUniversalMessage> => {
      options?.onSettlement?.({
        usage: { promptTokens: 12, completionTokens: 3, totalTokens: 15 },
        cost: { status: 'unknown', reason: 'no-rate' },
      });
      return {
        id: 'reply',
        role: 'assistant',
        content,
        state: 'complete',
        timestamp: new Date(),
        metadata,
      };
    },
    generateResponse: async () => ({ content: '' }),
    supportsTools: () => true,
    validateConfig: () => true,
  };
}

const ENDINGS: [Record<string, string>, boolean][] = [
  [{ finishReason: 'length' }, true],
  [{ finishReason: 'max_tokens' }, true],
  [{ stopReason: 'max_tokens' }, true],
  [{ finishReason: 'incomplete' }, true],
  [{ finishReason: 'stop' }, false],
  [{ stopReason: 'end_turn' }, false],
  [{}, false],
];

describe('an answer that reached its length bound', () => {
  it.each(ENDINGS)('is marked when agent.run ends on %j: %s', async (metadata, cut) => {
    const outcome = await new RobotaAgentRun({
      createProvider: () => provider('We open at', metadata),
    }).execute(request(), signal, context().value);
    expect(outcome).toMatchObject({ result: { output: 'We open at', modelCalls: 1 } });
    expect('result' in outcome && outcome.result.cut).toBe(cut ? true : undefined);
  });

  it.each(ENDINGS)('is marked when agent.turn ends on %j: %s', async (metadata, cut) => {
    const outcome = await new RobotaAgentTurn({
      createProvider: () => provider('We open at', metadata),
    }).execute({ input: 'hi', model: 'a' }, signal);
    expect(outcome.result).toEqual({ output: 'We open at', ...(cut ? { cut: true } : {}) });
  });
});

describe('an answer whose length bound was used up before it began', () => {
  const silent = { createProvider: () => provider('', { finishReason: 'length' }) };

  it.each([
    ['agent.run', () => new RobotaAgentRun(silent).execute(request(), signal, context().value)],
    ['agent.turn', () => new RobotaAgentTurn(silent).execute({ input: 'hi', model: 'a' }, signal)],
  ])(
    'fails %s with its reason and its use, instead of succeeding with nothing',
    async (name, run) => {
      await expect(run()).rejects.toMatchObject({
        code: 'failed',
        reason: `${name}/output-limit`,
        message: expect.stringMatching(
          /maxOutputTokens.*thinks before it answers counts against it too/,
        ),
        usage: { units: expect.any(Number), status: 'reported' },
      });
    },
  );

  it.each(['agent.run', 'agent.turn'])(
    'is not the bound %s sets when its request names none',
    async (name) => {
      const stub = provider('ok');
      const chat = vi.spyOn(stub, 'chat');
      const config = { createProvider: () => stub };
      if (name === 'agent.run')
        await new RobotaAgentRun(config).execute(request(), signal, context().value);
      else await new RobotaAgentTurn(config).execute({ input: 'hi', model: 'a' }, signal);
      // Thinking alone was seen to take more than 600.
      expect(chat.mock.calls[0]?.[1]?.maxTokens).toBeGreaterThanOrEqual(2_000);
    },
  );

  it('keeps what the agent had said before, and marks that more was to come', async () => {
    const replies: IModelReply[] = [
      {
        content: 'Let me look.',
        toolCalls: [{ id: 'c1', name: 'shop__lookup', arguments: '{}' }],
        usage: spent(1),
      },
      { content: null, toolCalls: [], usage: spent(1), cut: true },
    ];
    const outcome = await runAgentSegment(
      request(),
      context().value,
      async () => replies.shift()!,
      signal,
      hosted('mugs'),
    );
    expect(outcome).toMatchObject({ result: { output: 'Let me look.', cut: true } });
  });

  it('leaves an agent that simply had nothing to say alone', async () => {
    const outcome = await new RobotaAgentRun({
      createProvider: () => provider('', { finishReason: 'stop' }),
    }).execute(request(), signal, context().value);
    expect(outcome).toMatchObject({ result: { output: '' } });
  });

  it('never gives the words of the session that ran a turn as the answer of its model', async () => {
    const outcome = await new RobotaAgentTurn({
      createProvider: () => provider('', { finishReason: 'stop' }),
    }).execute({ input: 'hi', model: 'a' }, signal);
    expect(outcome.result).toEqual({ output: '' });
  });
});

describe('what an agent turn may use', () => {
  it('stops before its model call when the text alone would pass its allowance', async () => {
    const stub = provider('ok');
    const chat = vi.spyOn(stub, 'chat');
    const turn = new RobotaAgentTurn({ createProvider: () => stub });
    const ask = (input: string) => turn.execute({ input, model: 'a' }, signal, { allowance: 500 });
    expect(await ask('a'.repeat(1_000))).toMatchObject({ result: { output: 'ok' } });
    expect(chat).toHaveBeenCalledTimes(1);
    await expect(ask('\uAC00'.repeat(1_000))).rejects.toMatchObject({
      code: 'failed',
      reason: 'agent.turn/unit-limit',
      usage: { units: 0, detail: {}, status: 'reported' },
    });
    expect(chat).toHaveBeenCalledTimes(1);
  });
});

describe('a project near the end of its day', () => {
  it('ends a run that would pass its limit as failed, for an operator project too', async () => {
    const stub = provider('ok');
    const chat = vi.spyOn(stub, 'chat');
    const { host, operator } = operatedHost({
      capabilities: [
        agentRun({ models: ['a'], defaultModel: 'a', provider: { createProvider: () => stub } }),
      ],
    });
    const { id } = await host.directory.createProject('operated', { dailyUnitLimit: 100 });
    const submit = (runId: string, input: string) =>
      operator.runInProject(id, runId, { capability: 'agent.run@1', request: { input } });
    expect(await submit('run-near-0001', 'hi')).toMatchObject({ status: 'succeeded' });
    const ended = await submit('run-near-0002', 'word '.repeat(200));
    expect(ended).toMatchObject({
      status: 'failed',
      error: { code: 'failed', reason: 'agent.run/unit-limit' },
      usage: { units: 0, status: 'reported' },
    });
    expect(chat).toHaveBeenCalledTimes(1);
  });
});
