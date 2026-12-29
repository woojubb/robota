import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { toProviderError } from '@robota-sdk/agent-core';
import {
  addUsage,
  createStandaloneHost,
  DomainError,
  ExecutionError,
  previewResourceCharges,
  UNKNOWN_USAGE,
  type IExecutionContext,
  type IUsage,
} from '@robota-sdk/agent-platform';
import { PlatformClient } from '@robota-sdk/agent-platform/client';
import { serveFetch } from '@robota-sdk/agent-platform/node';
import { afterEach, describe, expect, it } from 'vitest';

import {
  MAX_CONVERSATION_CHARS,
  runAgentSegment,
  type IModelReply,
  type TLoopMessage,
} from '../agent-loop.js';
import { startAgentRun } from '../contract/index.js';
import {
  AGENT_RUN,
  createAgentRunCapability,
  createAgentTurnCapability,
  fixtureAgentRun,
  runResourceMeters,
  type IAgentRunRunRequest,
} from '../index.js';

const CTX = { projectId: 'p_test', connections: [] };
const weather = {
  name: 'get_weather',
  description: 'Weather for a city',
  parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
};

describe('agent.run@1 capability', () => {
  const capability = createAgentRunCapability({ models: ['a', 'b'], defaultModel: 'a' });

  it('resolves the model, the tools and the model-call bound', () => {
    expect(capability.normalize({ input: 'hi' }, CTX)).toEqual({
      input: 'hi',
      model: 'a',
      tools: [],
      mcpServers: [],
      connections: [],
      maxModelCalls: 12,
    });
    expect(
      capability.normalize({ input: 'hi', tools: [weather], model: 'b', maxModelCalls: 3 }, CTX),
    ).toMatchObject({ model: 'b', tools: [weather], maxModelCalls: 3 });
  });

  it('refuses malformed tools and requests', () => {
    const bad = [
      { input: '' },
      { input: 'x', extra: 1 },
      { input: 'x', model: 'c' },
      { input: 'x', tools: [{ ...weather, name: '1bad' }] },
      { input: 'x', tools: [{ ...weather, parameters: { type: 'string' } }] },
      { input: 'x', tools: [weather, weather] },
      { input: 'x', tools: [{ ...weather, extra: true }] },
      { input: 'x', maxModelCalls: 99 },
    ];
    for (const raw of bad)
      expect(() => capability.normalize(raw, CTX), JSON.stringify(raw)).toThrow(DomainError);
  });

  it('names the field it refuses, also one it does not know', () => {
    const turn = createAgentTurnCapability({ models: ['a'], defaultModel: 'a' });
    for (const { normalize } of [capability, turn]) {
      expect(() => normalize({ input: 'x', temprature: 1 }, CTX)).toThrow(
        /^temprature: unknown field$/,
      );
      expect(() => normalize({ input: '' }, CTX)).toThrow(/^input: /);
      expect(() => normalize('x', CTX)).toThrow(/^request: /);
    }
    expect(() =>
      capability.normalize({ input: 'x', tools: [{ ...weather, strict: true }] }, CTX),
    ).toThrow(/^tools\.0\.strict: unknown field$/);
    expect(() => capability.normalizeAnswer!({ toolResults: [], extra: 1 }, {})).toThrow(
      /^answer\./,
    );
    const answer = { toolResults: [{ toolCallId: 'c1', output: 'x' }], results: [] };
    expect(() => capability.normalizeAnswer!(answer, {})).toThrow(
      /^answer\.results: unknown field$/,
    );
  });

  it('takes an answer only when it covers every asked tool call exactly once', () => {
    const asked = {
      toolCalls: [
        { id: 'c1', name: 'get_weather', arguments: {} },
        { id: 'c2', name: 'get_weather', arguments: {} },
      ],
    };
    const answer = capability.normalizeAnswer!;
    expect(
      answer(
        {
          toolResults: [
            { toolCallId: 'c2', output: { temp: 3 } },
            { toolCallId: 'c1', output: 'sunny' },
          ],
        },
        asked,
      ),
    ).toMatchObject({ toolResults: [{ toolCallId: 'c2' }, { toolCallId: 'c1' }] });
    for (const raw of [
      { toolResults: [{ toolCallId: 'c1', output: 'x' }] },
      {
        toolResults: [
          { toolCallId: 'c1', output: 'x' },
          { toolCallId: 'c3', output: 'x' },
        ],
      },
      {
        toolResults: [
          { toolCallId: 'c1', output: 'x' },
          { toolCallId: 'c1', output: 'x' },
        ],
      },
      { toolResults: [{ toolCallId: 'c1' }, { toolCallId: 'c2', output: 'x' }] },
      { toolResults: [] },
      { results: [] },
    ]) {
      expect(() => answer(raw, asked), JSON.stringify(raw)).toThrow(DomainError);
    }
  });

  it('describes an example with a tool, so a console can offer it', () => {
    expect(capability.describe()).toMatchObject({
      continues: true,
      example: { input: expect.any(String), tools: [{ name: 'get_weather' }] },
    });
  });
});

/** A model that follows a script, recording what it was sent. */
function scripted(replies: IModelReply[]) {
  const seen: { messages: TLoopMessage[]; tools: boolean; names: string[] }[] = [];
  return {
    seen,
    call: async (messages: TLoopMessage[], options: { tools: { name: string }[] }) => {
      seen.push({
        messages: structuredClone(messages),
        tools: options.tools.length > 0,
        names: options.tools.map((tool) => tool.name),
      });
      const reply = replies.shift();
      if (!reply) throw new Error('script ran out');
      return reply;
    },
  };
}

function context(overrides: Partial<IExecutionContext> = {}) {
  const steps: unknown[] = [];
  return {
    steps,
    context: {
      run: { projectId: 'p_test', runId: 'run-test' },
      connection: async () => undefined,
      saveConnectionSecrets: async () => false,
      claimConnectionRenewal: async () => true,
      flagConnection: async () => undefined,
      spending: async () => undefined,
      report: async (batch: unknown[]) => (steps.push(...batch), true),
      ...overrides,
    } satisfies IExecutionContext,
  };
}

const usage: IUsage = {
  units: 15,
  detail: { promptTokens: 10, completionTokens: 5 },
  status: 'reported',
};
const request = (over: Partial<IAgentRunRunRequest> = {}): IAgentRunRunRequest => ({
  input: 'Weather in Seoul?',
  model: 'a',
  tools: [weather],
  mcpServers: [],
  connections: [],
  maxModelCalls: 6,
  ...over,
});

describe('the agent loop', () => {
  const signal = new AbortController().signal;

  it.each([true, false])(
    'prices only fully counted calls after a tool reply (old checkpoint: %s)',
    async (old) => {
      const stated = { ...usage, detail: { ...usage.detail, modelCalls: 1, chargeMicroUsd: 20 } };
      const model = scripted([
        {
          content: null,
          toolCalls: [{ id: 'c1', name: 'get_weather', arguments: '{"city":"Seoul"}' }],
          usage: stated,
        },
        { content: 'Done.', toolCalls: [], usage: stated },
      ]);
      const first = await runAgentSegment(request(), context().context, model.call, signal);
      if (!('action' in first)) throw new Error('expected an action');
      const state = JSON.parse(JSON.stringify(first.state));
      const initial = structuredClone(first.usage);
      if (old) {
        delete state.countsProviderCalls;
        delete initial.detail.modelCalls;
      }
      const next = context({
        state,
        answer: { toolResults: [{ toolCallId: 'c1', output: 'sunny' }] },
      });
      const last = await runAgentSegment(request(), next.context, model.call, signal);
      const rows = runResourceMeters[AGENT_RUN](addUsage(initial, last.usage));
      const calls = rows.find((row) => row.action === 'inference');
      if (!calls) throw new Error('missing call count');
      expect(calls).toMatchObject({ quantity: old ? 1 : 2, costMicroUsd: 40 });
      expect(!!calls.quantityIncomplete).toBe(old);
      const period = { from: '2026-01-01', to: '2026-01-01' };
      const scope = { source: 'platform', outcome: 'succeeded' } as const;
      const report = {
        ...period,
        projectId: 'one',
        rows: [{ ...calls, ...scope, observations: 1 }],
        costMicroUsd: 40,
        costIncomplete: false,
      };
      const rates = [
        { ...scope, service: 'model', action: 'inference', unit: 'call', microUsd: 3, per: 1 },
      ];
      const preview = previewResourceCharges(report, { ...period, version: 'example', rates });
      expect(preview.subtotalMicroUsd).toBe(old ? null : 6);
    },
  );

  it('asks the caller for its tool, then answers from the result in the next segment', async () => {
    const model = scripted([
      {
        content: 'Checking.',
        toolCalls: [{ id: 'c1', name: 'get_weather', arguments: '{"city":"Seoul"}' }],
        usage,
      },
      { content: 'It is 3°C and sunny in Seoul.', toolCalls: [], usage },
    ]);
    const first = context();
    const asked = await runAgentSegment(request(), first.context, model.call, signal);
    expect(asked).toMatchObject({
      action: { toolCalls: [{ id: 'c1', name: 'get_weather', arguments: { city: 'Seoul' } }] },
      usage: { units: 15, status: 'reported' },
    });
    expect(first.steps).toEqual([
      { type: 'message', text: 'Checking.' },
      { type: 'tool_call', id: 'c1', name: 'get_weather', arguments: { city: 'Seoul' } },
    ]);
    if (!('action' in asked)) throw new Error('expected an action');

    const second = context({
      state: JSON.parse(JSON.stringify(asked.state)),
      answer: { toolResults: [{ toolCallId: 'c1', output: { temp: 3, sky: 'sunny' } }] },
    });
    const done = await runAgentSegment(request(), second.context, model.call, signal);
    expect(done).toMatchObject({
      result: { output: 'Checking.\n\nIt is 3°C and sunny in Seoul.', modelCalls: 2 },
      usage: { units: 15 },
    });
    expect(second.steps).toEqual([
      { type: 'tool_result', id: 'c1', name: 'get_weather', output: '{"temp":3,"sky":"sunny"}' },
      { type: 'message', text: 'It is 3°C and sunny in Seoul.' },
    ]);
    expect(model.seen[1]?.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
    ]);
  });

  it('answers calls to tools it was not given, and bad arguments, itself so the model can recover', async () => {
    const model = scripted([
      {
        content: null,
        toolCalls: [
          { id: 'c1', name: 'delete_everything', arguments: '{}' },
          { id: 'c2', name: 'get_weather', arguments: 'not json' },
        ],
        usage,
      },
      { content: 'Sorry, I could not look that up.', toolCalls: [], usage },
    ]);
    const run = context();
    const done = await runAgentSegment(request(), run.context, model.call, signal);
    expect(done).toMatchObject({ result: { output: 'Sorry, I could not look that up.' } });
    const tools = model.seen[1]?.messages.filter((message) => message.role === 'tool');
    expect(tools?.map((message) => message.content)).toEqual([
      'Error: There is no tool named "delete_everything".',
      'Error: The arguments were not a JSON object; call it again.',
    ]);
  });

  it('merges its own results with the caller’s in the order the model called them', async () => {
    const model = scripted([
      {
        content: null,
        toolCalls: [
          { id: 'c1', name: 'nope', arguments: '{}' },
          { id: 'c2', name: 'get_weather', arguments: '{"city":"Busan"}' },
        ],
        usage,
      },
      { content: 'Done.', toolCalls: [], usage },
    ]);
    const asked = await runAgentSegment(request(), context().context, model.call, signal);
    if (!('action' in asked)) throw new Error('expected an action');
    expect(asked.action).toEqual({
      toolCalls: [{ id: 'c2', name: 'get_weather', arguments: { city: 'Busan' } }],
    });
    await runAgentSegment(
      request(),
      context({
        state: asked.state,
        answer: { toolResults: [{ toolCallId: 'c2', output: 'cloudy', isError: false }] },
      }).context,
      model.call,
      signal,
    );
    const tools = model.seen[1]?.messages.filter((message) => message.role === 'tool');
    expect(tools?.map((message) => (message.role === 'tool' ? message.toolCallId : ''))).toEqual([
      'c1',
      'c2',
    ]);
  });

  it('makes its last allowed model call without tools so the agent answers', async () => {
    const model = scripted([
      { content: null, toolCalls: [{ id: 'c1', name: 'nope', arguments: '{}' }], usage },
      { content: 'Best I can say.', toolCalls: [], usage },
    ]);
    const done = await runAgentSegment(
      request({ maxModelCalls: 2 }),
      context().context,
      model.call,
      signal,
    );
    expect(model.seen.map((call) => call.tools)).toEqual([true, false]);
    expect(done).toMatchObject({ result: { output: 'Best I can say.', modelCalls: 2 } });
  });

  it('continues an earlier conversation with a fresh bound of model calls', async () => {
    const model = scripted([{ content: 'Yes, still sunny.', toolCalls: [], usage }]);
    const earlier: TLoopMessage[] = [
      { role: 'user', content: 'Weather in Seoul?' },
      { role: 'assistant', content: 'Sunny.' },
    ];
    await runAgentSegment(
      request({ input: 'And tomorrow?' }),
      context({ state: { messages: earlier, modelCalls: 0 } }).context,
      model.call,
      signal,
    );
    expect(model.seen[0]?.messages).toEqual([
      ...earlier,
      { role: 'user', content: 'And tomorrow?' },
    ]);
  });

  it('returns everything it said in the run, also beside its tool calls and before its caller answered', async () => {
    const asking = (content: string | null, id: string): IModelReply => ({
      content,
      toolCalls: [{ id, name: 'get_weather', arguments: '{}' }],
      usage,
    });
    const said = async (replies: IModelReply[]) => {
      const model = scripted(replies);
      let state: unknown = {
        // An earlier run of the same conversation: what it said is not said again.
        messages: [
          { role: 'user', content: 'Hello' },
          { role: 'assistant', content: 'Hi there.' },
        ],
        modelCalls: 0,
      };
      let answer: unknown;
      for (;;) {
        const outcome = await runAgentSegment(
          request(),
          context({ state, ...(answer ? { answer } : {}) }).context,
          model.call,
          signal,
        );
        if (!('action' in outcome)) return outcome.result;
        const [call] = (outcome.action as { toolCalls: { id: string }[] }).toolCalls;
        state = outcome.state;
        answer = { toolResults: [{ toolCallId: call?.id, output: 'sunny' }] };
      }
    };
    const end = (content: string | null): IModelReply => ({ content, toolCalls: [], usage });
    expect(await said([asking('Let me look.', 'c1'), asking(null, 'c2'), end('Sunny.')])).toEqual({
      output: 'Let me look.\n\nSunny.',
      modelCalls: 3,
    });
    expect(await said([asking('It is sunny, I noted it down.', 'c1'), end(null)])).toEqual({
      output: 'It is sunny, I noted it down.',
      modelCalls: 2,
    });
    expect(await said([end(null)])).toEqual({ output: '', modelCalls: 1 });
    // What it said last is always whole; the earliest makes room where a result could not hold it all.
    const long = 'x'.repeat(50_000);
    expect(await said([asking(long, 'c1'), asking('Nearly.', 'c2'), end(long)])).toEqual({
      output: `Nearly.\n\n${long}`,
      modelCalls: 3,
    });
  });

  it('marks usage unknown once any model call could not report tokens', async () => {
    const model = scripted([
      {
        content: null,
        toolCalls: [{ id: 'c1', name: 'nope', arguments: '{}' }],
        usage: UNKNOWN_USAGE,
      },
      { content: 'Done.', toolCalls: [], usage },
    ]);
    const done = await runAgentSegment(request(), context().context, model.call, signal);
    const { units, detail, status } = done.usage;
    expect(status).toBe('unknown');
    // The call that stated nothing counts as an estimate, which the usage names.
    expect(units).toBe(15 + (detail.estimatedUnits ?? 0));
    expect(detail.estimatedUnits).toBeGreaterThan(0);
  });

  it('answers without saving a conversation too long to keep, and stops before asking with one', async () => {
    const huge = 'x'.repeat(MAX_CONVERSATION_CHARS);
    const answering = scripted([{ content: 'Short answer.', toolCalls: [], usage }]);
    const done = await runAgentSegment(
      request({ input: huge }),
      context().context,
      answering.call,
      signal,
    );
    expect(done).toMatchObject({ result: { output: 'Short answer.' } });
    expect('state' in done).toBe(false);
    const asking = scripted([
      { content: null, toolCalls: [{ id: 'c1', name: 'get_weather', arguments: '{}' }], usage },
    ]);
    await expect(
      runAgentSegment(request({ input: huge }), context().context, asking.call, signal),
    ).rejects.toMatchObject({
      code: 'failed',
      reason: 'agent.run/conversation-too-large',
      usage: { units: 15 },
    });
  });

  it('names the charge a failed call did not state, even when the segment made no other', async () => {
    const failing = async (): Promise<IModelReply> => {
      throw new Error('upstream 500');
    };
    await expect(
      runAgentSegment(request(), context().context, failing, signal),
    ).rejects.toMatchObject({
      usage: { detail: { unstatedCharges: 1 }, status: 'unknown' },
    });
  });

  it('names why the model call failed, and blames the model for no other throw', async () => {
    const failsOnSecondCall = (error: Error) => {
      let calls = 0;
      return async (): Promise<IModelReply> => {
        if (calls++ > 0) throw error;
        return { content: null, toolCalls: [{ id: 'c1', name: 'nope', arguments: '{}' }], usage };
      };
    };
    const refused = toProviderError(
      Object.assign(new Error('vendor-own-words'), { status: 402 }),
      'stub',
      'chat',
    );
    for (const [error, reason] of [
      [refused, 'agent.run/model-billing'],
      [new Error('upstream 500'), 'agent.run/model-error'],
    ] as const) {
      await expect(
        runAgentSegment(request(), context().context, failsOnSecondCall(error), signal),
      ).rejects.toMatchObject({
        code: 'failed',
        message: 'The model call failed',
        reason,
        // The call that failed may have been charged, so the run says its sum leaves one out.
        usage: { detail: { promptTokens: 10, unstatedCharges: 1 } },
      });
    }

    const reporting = context({
      report: async () => {
        throw new Error('steps could not be stored');
      },
    });
    const answering = scripted([{ content: 'Hello.', toolCalls: [], usage }]);
    const elsewhere = await runAgentSegment(
      request(),
      reporting.context,
      answering.call,
      signal,
    ).catch((error: unknown) => error);
    expect(elsewhere).toBeInstanceOf(ExecutionError);
    expect(elsewhere).toMatchObject({
      code: 'failed',
      message: 'The agent run failed',
      usage: { units: 15 },
    });
    expect((elsewhere as ExecutionError).reason).toBeUndefined();
  });

  it('keeps what it spent when the run is cancelled', async () => {
    const controller = new AbortController();
    const model = scripted([
      { content: null, toolCalls: [{ id: 'c1', name: 'nope', arguments: '{}' }], usage },
    ]);
    const call = async (messages: TLoopMessage[], options: { tools: { name: string }[] }) => {
      const reply = await model.call(messages, options);
      controller.abort();
      return reply;
    };
    const stopped = await runAgentSegment(
      request(),
      context().context,
      call,
      controller.signal,
    ).catch((error: unknown) => error);
    expect(stopped).toBeInstanceOf(ExecutionError);
    expect(stopped).toMatchObject({ code: 'cancelled', usage: { units: 15 } });
  });
});

describe('agent.run@1 on a standalone host', () => {
  let server: Server | undefined;
  afterEach(
    () => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())),
  );

  it('waits for the caller’s tool, resumes with its result, and continues in a later run', async () => {
    const host = createStandaloneHost({
      capabilities: [fixtureAgentRun()],
      operatorTokens: ['operator-token-for-tests'],
    });
    server = await serveFetch((req) => host.fetch(req), { port: 0, bind: '127.0.0.1' });
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const operator = new PlatformClient({ baseUrl, token: 'operator-token-for-tests' });
    const project = await operator.createProject('agents');
    const caller = operator.withToken((await operator.issueKey(project.id, 'k')).secret);
    const tools = [{ ...weather, name: 'lookup' }];

    const asked = await startAgentRun(caller, 'run-agent-001', { input: 'Seoul', tools });
    expect(asked).toMatchObject({
      capability: AGENT_RUN,
      status: 'requires_action',
      action: { request: { toolCalls: [{ name: 'lookup', arguments: { city: 'Seoul' } }] } },
      steps: [{ type: 'message' }, { type: 'tool_call', name: 'lookup' }],
    });
    const call = (asked.action?.request as { toolCalls: { id: string }[] }).toolCalls[0];
    await caller.answerRun('run-agent-001', {
      actionId: asked.action?.id ?? '',
      answer: { toolResults: [{ toolCallId: call?.id ?? '', output: '3°C' }] },
    });
    const done = await caller.waitForRun('run-agent-001');
    expect(done).toMatchObject({
      status: 'succeeded',
      result: { output: 'Looking that up with lookup.\n\nlookup says: 3°C', modelCalls: 2 },
      usage: { status: 'reported' },
    });
    expect(done.steps?.map((step) => (step as { type: string }).type)).toEqual([
      'message',
      'tool_call',
      'tool_result',
      'message',
    ]);

    const next = await startAgentRun(
      caller,
      'run-agent-002',
      { input: 'thanks' },
      { previousRunId: 'run-agent-001' },
    );
    expect(next).toMatchObject({
      status: 'succeeded',
      previousRunId: 'run-agent-001',
      result: { output: 'echo: thanks' },
    });
  });
});
