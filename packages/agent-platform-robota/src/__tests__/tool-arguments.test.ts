import type { IExecutionContext, IUsage } from '@robota-sdk/agent-platform';
import { describe, expect, it } from 'vitest';

import { runAgentSegment, type IModelReply, type TLoopMessage } from '../agent-loop.js';
import type { IAgentRunRunRequest } from '../agent-run.js';
import { argumentsJudge } from '../tool-arguments.js';

type TFields = Record<string, unknown>;

const text = { type: 'string' };
const entry = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['remind', 'todo'] },
    title: text,
    leadMinutes: { type: 'integer', minimum: 0, maximum: 60 },
    ends: { type: ['string', 'null'] },
    repeat: {
      type: 'object',
      properties: {
        every: { enum: ['day', 'week'] },
        days: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 7 } },
      },
      required: ['every'],
    },
  },
  required: ['kind', 'title'],
};
const todo = { kind: 'todo', title: 'x' };

/** What the project gets of a call, or what its agent is told instead. */
const judged = (parameters: TFields, args: TFields): TFields | string => {
  const outcome = argumentsJudge(parameters)(args);
  return 'refusal' in outcome ? outcome.refusal : outcome.args;
};
const field = (schema: unknown, value: unknown, rest: TFields = {}) =>
  judged({ type: 'object', properties: { field: schema, ...rest } }, { field: value });

describe('the arguments a model sends to a function tool', () => {
  it('are refused with the field, what is wanted and the choices', () => {
    const told = (args: TFields) => judged(entry, args);
    expect(told({ kind: 'party' })).toBe(
      'Nothing was done: arguments.title: required property missing; arguments.kind: value "party" is not one of the allowed enum values: "remind", "todo". Put it right and call the tool again.',
    );
    expect(told({ ...todo, title: 7 })).toContain('arguments.title: expected string, got number');
    expect(told({ ...todo, title: null })).toContain('arguments.title: expected string, got null');
    expect(told({ ...todo, leadMinutes: 61 })).toContain(
      'arguments.leadMinutes: value 61 is above',
    );
    expect(told({ ...todo, leadMinutes: 1.5 })).toContain('expected integer');
    expect(told({ ...todo, repeat: { days: [1, 9] } })).toMatch(
      /arguments\.repeat\.every: required.*arguments\.repeat\.days\[1\]: value 9 is above maximum 7/,
    );
  });

  it('lose null where a field is not required, and keep it where the schema means it', () => {
    const given = { ...todo, leadMinutes: null, ends: null, repeat: { every: 'day', days: null } };
    expect(judged(entry, given)).toEqual({ ...todo, ends: null, repeat: { every: 'day' } });
    expect(judged(entry, { ...todo, repeat: null })).toEqual(todo);
  });

  it('keep what the schema says nothing of, and are refused for what it forbids', () => {
    const made = { ...todo, say: 'boo', constructor: 1, repeat: { every: 'day', until: null } };
    expect(judged(entry, made)).toEqual(made);
    const says = (additionalProperties: unknown, args: TFields) =>
      judged({ type: 'object', properties: { a: text }, additionalProperties }, args);
    expect(says(true, { a: 'x', say: 'boo' })).toEqual({ a: 'x', say: 'boo' });
    expect(says(false, { a: 'x', say: 'boo' })).toContain(
      'arguments.say: unexpected additional property',
    );
    expect(says(text, { a: 'x', say: 'boo' })).toEqual({ a: 'x', say: 'boo' });
    expect(says(text, { a: 'x', say: 1 })).toContain('arguments.say: expected string');
    // A schema in words only, and one with nothing but words for what a list holds.
    for (const bare of [{ type: 'object' }, { type: 'object', properties: {} }])
      expect(judged(bare, { city: 'Seoul', unit: 'C' })).toEqual({ city: 'Seoul', unit: 'C' });
    const list = { type: 'array', items: { type: 'object', properties: { a: text } } };
    expect(field(list, [{ a: 'x', say: 'boo' }])).toEqual({ field: [{ a: 'x', say: 'boo' }] });
    expect(
      field({ anyOf: [{ type: 'object', properties: { a: text } }, text] }, { say: 'boo' }),
    ).toEqual({ field: { say: 'boo' } });
  });

  it('may be null where the schema says so in the other ways there are', () => {
    const needs = (schema: TFields, value: unknown) =>
      judged({ type: 'object', properties: { a: schema }, required: ['a'] }, { a: value });
    const object = { type: 'object', properties: { b: text }, required: ['b'] };
    for (const schema of [
      { type: 'string', nullable: true },
      { type: 'string', enum: ['x', null] },
      { type: 'string', enum: ['x', null], nullable: true },
      { enum: ['x', 'y'], nullable: true },
      { ...object, nullable: true },
      { anyOf: [text, { type: 'integer' }], nullable: true },
      { $ref: '#', nullable: true },
    ]) {
      expect(needs(schema, null), JSON.stringify(schema)).toEqual({ a: null });
      // Not required, it is a value all the same.
      expect(field(schema, null), JSON.stringify(schema)).toEqual({ field: null });
    }
    expect(needs({ type: 'string', nullable: true }, 1)).toContain('expected string, got number');
    expect(needs({ type: 'string', enum: ['x', null] }, 'z')).toContain('enum values: "x". Put');
    expect(needs({ ...object, nullable: true }, {})).toContain('arguments.a.b: required');
    expect(needs({ type: 'string', nullable: false }, null)).toContain('got null');
    expect(judged({ ...object, nullable: true }, {})).toContain('arguments.b: required');
  });

  it('are never refused for a part that cannot be judged, nor lose anything by it', () => {
    const odd = { any: 1, more: { of: [null] } };
    for (const schema of [
      { $ref: '#' },
      { oneOf: [{ type: 'string' }, { type: 'number' }] },
      { allOf: [{ type: 'object', properties: { a: text }, required: ['a'] }] },
      { not: { type: 'object' } },
      {},
      { type: 'object', allOf: [{ properties: { any: text } }] },
      { type: 'object', properties: { of: text }, allOf: [{ properties: { any: text } }] },
      { type: 'object', properties: { of: text }, $ref: '#' },
      {
        type: 'object',
        properties: { of: text },
        patternProperties: { '^(any|more)$': {} },
        additionalProperties: false,
      },
      { anyOf: [{ type: 'string' }, { $ref: '#' }] },
    ])
      expect(field(schema, odd), JSON.stringify(schema)).toEqual({ field: odd });
    // What stands beside such a part is judged all the same.
    expect(
      field({ type: 'object', properties: { of: text }, allOf: [{}] }, { of: 1, any: 1 }),
    ).toContain('arguments.field.of: expected string');
    expect(field({ $ref: '#' }, odd, { a: text })).toEqual({ field: odd });
    expect(judged({ type: 'object', properties: {}, required: ['a'] }, { a: 1 })).toEqual({ a: 1 });
    // Forbidding other fields stands beside it, and no part of it is heard.
    const closed = { type: 'object', additionalProperties: false, allOf: [{}] };
    expect(field({ ...closed, properties: { of: text } }, odd)).toContain('unexpected additional');
  });

  it('are not tried against a pattern, which would run an expression of the project here', () => {
    const slow = { type: 'string', pattern: '^(a+)+$', minLength: 2 };
    const start = performance.now();
    expect(field(slow, `${'a'.repeat(40)}!`)).toEqual({ field: `${'a'.repeat(40)}!` });
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(field(slow, 'a')).toContain('size 1 is below minLength 2');
    expect(field({ type: 'string', pattern: '(?i)a' }, 'A')).toEqual({ field: 'A' });
  });

  it('are judged however deep they are nested, and end no run however many faults they have', () => {
    let schema: TFields = { type: 'array', items: { type: 'integer' } };
    let value: unknown = Array.from({ length: 500 }, () => 'x');
    for (let level = 0; level < 14; level += 1) {
      schema = { type: ['object', 'null'], properties: { in: schema } };
      value = { in: value };
    }
    expect(field(schema, value)).toMatch(
      /\[0\]: expected number, got string.*; and 490 more\. Put/,
    );
    const members = Array.from({ length: 350 }, (_, i) => ({ type: 'string', enum: [`c${i}`] }));
    const list = Array.from({ length: 350 }, () => 1);
    expect(field({ type: 'array', items: { anyOf: members } }, list)).toEqual({ field: list });
  });

  it('are handed on unjudged where judging them would take too long, or fails', () => {
    const members = Array.from({ length: 500 }, (_, i) => ({ type: 'string', enum: [`c${i}`] }));
    const many = { type: 'array', items: { anyOf: members } };
    const few = field(many, ['x']);
    expect(few).toContain('allowed shapes');
    expect(few.length).toBeLessThan(1_500);
    const list = Array.from({ length: 2_000 }, () => 'x');
    expect(field(many, list)).toEqual({ field: list });
    const broken = Object.defineProperty({}, 'title', {
      enumerable: true,
      get: () => {
        throw new Error('no such value');
      },
    });
    expect(argumentsJudge(entry)(broken)).toEqual({ args: broken });
  });

  it('are refused in few words, however long the names the model made up are', () => {
    const names = Array.from({ length: 10 }, (_, i) => `${i}${'n'.repeat(3_000)}`);
    const made = Object.fromEntries(names.map((name) => [name, 1]));
    const told = judged({ type: 'object', properties: {}, additionalProperties: false }, made);
    expect(told.length).toBeLessThan(1_500);
  });
});

const usage: IUsage = { units: 10, detail: {}, status: 'reported' };
const signal = new AbortController().signal;

describe('a call with wrong arguments in an agent run', () => {
  const request = (over: Partial<IAgentRunRunRequest> = {}): IAgentRunRunRequest => ({
    input: 'Remind me',
    model: 'a',
    tools: [{ name: 'add_entry', description: 'Adds.', parameters: entry }],
    mcpServers: [],
    connections: [],
    maxModelCalls: 4,
    ...over,
  });

  function stage(...replies: [string, TFields][][]) {
    const steps: TFields[] = [];
    const seen: TLoopMessage[][] = [];
    let id = 0;
    const call = async (messages: TLoopMessage[]): Promise<IModelReply> => {
      seen.push(structuredClone(messages));
      const toolCalls = (replies.shift() ?? []).map(([name, args]) => ({
        id: `c${(id += 1)}`,
        name,
        arguments: JSON.stringify(args),
      }));
      return { content: toolCalls.length > 0 ? null : 'Done.', toolCalls, usage };
    };
    const context: IExecutionContext = {
      run: { projectId: 'p_test', runId: 'run-arguments' },
      connection: async () => undefined,
      saveConnectionSecrets: async () => false,
      claimConnectionRenewal: async () => true,
      flagConnection: async () => undefined,
      spending: async () => undefined,
      report: async (batch) => (steps.push(...(batch as TFields[])), true),
    };
    return { steps, seen, call, context };
  }

  it('is answered in the loop, and the project is asked only once it is right', async () => {
    const s = stage(
      [['add_entry', { kind: 'party', title: 'x' }]],
      [['add_entry', { ...todo, leadMinutes: null }]],
    );
    const outcome = await runAgentSegment(request(), s.context, s.call, signal);
    if (!('action' in outcome)) throw new Error('expected an action');
    // Both model calls count, as any other does.
    expect(outcome.usage.units).toBe(20);
    expect(outcome.action).toEqual({
      toolCalls: [{ id: 'c2', name: 'add_entry', arguments: todo }],
    });
    expect(s.steps).toEqual([
      {
        type: 'tool_call',
        id: 'c1',
        name: 'add_entry',
        arguments: { kind: 'party', title: 'x' },
      },
      {
        type: 'tool_result',
        id: 'c1',
        name: 'add_entry',
        output: expect.stringContaining('"remind", "todo"'),
        isError: true,
      },
      { type: 'tool_call', id: 'c2', name: 'add_entry', arguments: todo },
    ]);
    expect(s.seen[1]?.at(-1)).toMatchObject({
      role: 'tool',
      toolCallId: 'c1',
      content: expect.stringMatching(/^Error: Nothing was done: arguments\.kind/),
    });
  });

  it('holds back no right call beside it, and each result keeps its place', async () => {
    const s = stage([
      ['add_entry', { kind: 'party' }],
      ['add_entry', todo],
    ]);
    const outcome = await runAgentSegment(request(), s.context, s.call, signal);
    if (!('action' in outcome)) throw new Error('expected an action');
    expect(outcome.action).toEqual({
      toolCalls: [{ id: 'c2', name: 'add_entry', arguments: todo }],
    });
    const next = stage();
    await runAgentSegment(
      request(),
      {
        ...next.context,
        state: JSON.parse(JSON.stringify(outcome.state)),
        answer: { toolResults: [{ toolCallId: 'c2', output: 'saved' }] },
      },
      next.call,
      signal,
    );
    const results = next.seen[0]?.filter((message) => message.role === 'tool');
    expect(results?.map((message) => message.content)).toEqual([
      expect.stringMatching(/^Error: Nothing was done/),
      'saved',
    ]);
  });

  it('ends within the bound on model calls when it is never put right', async () => {
    const wrong: [string, TFields][] = [['add_entry', {}]];
    const s = stage(wrong, wrong, wrong, wrong);
    const outcome = await runAgentSegment(request(), s.context, s.call, signal);
    expect(outcome).toMatchObject({ result: { modelCalls: 4 } });
  });
});
