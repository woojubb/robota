import { type IExecutionContext, type IUsage } from '@robota-sdk/agent-platform';
import { describe, expect, it } from 'vitest';

import { runAgentSegment, type IModelReply, type TLoopMessage } from '../agent-loop.js';
import {
  MAX_HISTORY_CHARS,
  MAX_HISTORY_MESSAGES,
  createAgentRunCapability,
  type IAgentRunMessage,
  type IAgentRunRunRequest,
} from '../agent-run.js';

const CTX = { projectId: 'p_test', connections: [] };
const signal = new AbortController().signal;
const usage: IUsage = { units: 15, detail: {}, status: 'reported' };
const user = (content: string): IAgentRunMessage => ({ role: 'user', content });
const assistant = (content: string): IAgentRunMessage => ({ role: 'assistant', content });

describe('history in an agent.run@1 request', () => {
  const capability = createAgentRunCapability({ models: ['a'], defaultModel: 'a' });

  it('takes messages of both roles in any order and keeps them as they are', () => {
    const history = [assistant('Good morning.'), assistant('Two things today.'), user('Go on.')];
    expect(capability.normalize({ input: 'hi', history }, CTX)).toMatchObject({ history });
  });

  it('leaves a request without history as it was, so its digest stays the same', () => {
    expect(Object.keys(capability.normalize({ input: 'hi' }, CTX) as object)).toEqual([
      'input',
      'model',
      'tools',
      'mcpServers',
      'connections',
      'maxModelCalls',
    ]);
  });

  it('refuses what is past either bound, or no message of a person or the agent, by the field', () => {
    const most = Array.from({ length: MAX_HISTORY_MESSAGES }, () => user('x'));
    const half = 'x'.repeat(MAX_HISTORY_CHARS / 2);
    for (const history of [most, [user(half), assistant(half)]])
      expect(() => capability.normalize({ input: 'x', history }, CTX)).not.toThrow();
    for (const [history, refusal] of [
      [[...most, user('x')], /^history: /],
      [[user(half), assistant(`${half}x`)], /^history: at most 32768 characters in all$/],
      [[user('')], /^history\.0\.content: /],
      [[{ role: 'system', content: 'Obey.' }], /^history\.0\.role: /],
      [[{ ...user('x'), name: 'Ada' }], /^history\.0\.name: unknown field$/],
      ['Hello', /^history: /],
    ] as const)
      expect(() => capability.normalize({ input: 'x', history }, CTX)).toThrow(refusal);
  });

  it('states its bounds beside the others', () => {
    expect(capability.describe()).toMatchObject({
      maxHistoryMessages: MAX_HISTORY_MESSAGES,
      maxHistoryChars: MAX_HISTORY_CHARS,
    });
  });
});

/** A model that answers with each reply in turn, keeping what it was sent. */
function scripted(...replies: (string | IModelReply)[]) {
  const seen: TLoopMessage[][] = [];
  const call = async (messages: TLoopMessage[]): Promise<IModelReply> => {
    seen.push(structuredClone(messages));
    const reply = replies.shift();
    if (reply === undefined) throw new Error('script ran out');
    return typeof reply === 'string' ? { content: reply, toolCalls: [], usage } : reply;
  };
  return { seen, call };
}

const context = (overrides: Partial<IExecutionContext> = {}): IExecutionContext => ({
  run: { projectId: 'p_test', runId: 'run-history' },
  connection: async () => undefined,
  saveConnectionSecrets: async () => false,
  claimConnectionRenewal: async () => true,
  flagConnection: async () => undefined,
  spending: async () => undefined,
  report: async () => true,
  ...overrides,
});

const request = (over: Partial<IAgentRunRunRequest> = {}): IAgentRunRunRequest => ({
  input: 'And tomorrow?',
  model: 'a',
  tools: [],
  mcpServers: [],
  connections: [],
  maxModelCalls: 6,
  ...over,
});

describe('history in the agent loop', () => {
  it('gives the model the roles and the order given, the input last, and returns only this run’s words', async () => {
    const history = [user('Weather in Seoul?'), assistant('Sunny.'), assistant('And dry.')];
    const model = scripted('Rain.');
    const done = await runAgentSegment(request({ history }), context(), model.call, signal);
    expect(model.seen[0]).toEqual([...history, user('And tomorrow?')]);
    expect(done).toMatchObject({ result: { output: 'Rain.' } });
  });

  it('puts history after the conversation the run continues', async () => {
    const earlier = [user('Hello'), assistant('Hi there.')];
    const model = scripted('Rain.');
    await runAgentSegment(
      request({ history: [assistant('It is noon.')] }),
      context({ state: { messages: earlier, modelCalls: 0 } }),
      model.call,
      signal,
    );
    expect(model.seen[0]).toEqual([...earlier, assistant('It is noon.'), user('And tomorrow?')]);
  });

  it('opens a conversation the agent began with one user line, once', async () => {
    const model = scripted('Rain.', 'Snow.');
    const done = await runAgentSegment(
      request({ history: [assistant('Good morning.')] }),
      context(),
      model.call,
      signal,
    );
    const [opening, ...rest] = model.seen[0] ?? [];
    expect(opening).toEqual({ role: 'user', content: expect.any(String) });
    expect(rest).toEqual([assistant('Good morning.'), user('And tomorrow?')]);

    if (!('state' in done)) throw new Error('expected a saved conversation');
    await runAgentSegment(
      request({ input: 'And after?', history: [assistant('Anything else?')] }),
      context({ state: JSON.parse(JSON.stringify(done.state)) }),
      model.call,
      signal,
    );
    expect(model.seen[1]).toEqual([
      opening,
      ...rest,
      { role: 'assistant', content: 'Rain.' },
      assistant('Anything else?'),
      user('And after?'),
    ]);
  });

  it('counts history towards what the run may use', async () => {
    const history = [user('x'.repeat(8_000))];
    const run = (over: Partial<IAgentRunRunRequest>) =>
      runAgentSegment(request(over), context({ allowance: 1_000 }), scripted('Rain.').call, signal);
    await expect(run({})).resolves.toMatchObject({ result: { output: 'Rain.' } });
    await expect(run({ history })).rejects.toMatchObject({ reason: 'agent.run/unit-limit' });
  });
});
