import { describe, expect, it } from 'vitest';

import { settleAgainstJsonSchema, validateAgainstJsonSchema } from './structured-output';

import type { IParameterSchema } from '../interfaces/tool-schema';

const text: IParameterSchema = { type: 'string' };
const none: IParameterSchema = { type: 'null' };
const entry: IParameterSchema = {
  type: 'object',
  properties: {
    title: text,
    note: text,
    ends: { anyOf: [text, none] },
    repeat: { type: 'object', properties: { every: text, days: { type: 'array' } } },
  },
  required: ['title'],
};
const settled = (schema: IParameterSchema, value: unknown) =>
  settleAgainstJsonSchema(schema, value, '$');

describe('what a value leaves out by its schema', () => {
  it('is a property that is not required and written as null, at every depth', () => {
    const given = { title: 'x', note: null, repeat: { every: 'day', days: null } };
    expect(settled(entry, given)).toEqual({
      value: { title: 'x', repeat: { every: 'day' } },
      issues: [],
    });
    expect(settled({ type: 'array', items: entry }, [{ title: 'x', note: null }]).value).toEqual([
      { title: 'x' },
    ]);
    const map: IParameterSchema = { type: 'object', additionalProperties: entry };
    expect(settled(map, { a: { title: 'x', note: null } }).value).toEqual({ a: { title: 'x' } });
  });

  it('is not a null that is required, or that the schema allows as a value', () => {
    const given = { title: null, ends: null };
    expect(settled(entry, given)).toEqual({
      value: given,
      issues: ['$.title: expected string, got null'],
    });
  });

  it('is nothing in a value that leaves nothing out, which stays the very same', () => {
    const given = { title: 'x', repeat: { every: 'day' }, made: 'up' };
    const { value, issues } = settled(entry, given);
    expect(value).toBe(given);
    expect(issues).toEqual(['$.made: unexpected additional property']);
    for (const other of ['x', 7, null, undefined, [1]])
      expect(settled(entry, other).value).toBe(other);
  });

  it('counts for the sizes the schema sets', () => {
    const sized: IParameterSchema = { ...entry, minProperties: 2 };
    expect(settled(sized, { title: 'x', note: null }).issues).toEqual([
      '$: size 1 is below minProperties 2',
    ]);
  });

  it('is judged by the member of a union that the value is of', () => {
    const union: IParameterSchema = {
      anyOf: [
        none,
        { type: 'object', properties: { a: text, c: text }, required: ['a'] },
        { type: 'object', properties: { b: text, c: text }, required: ['b'] },
      ],
    };
    expect(settled(union, { b: 'x', c: null })).toEqual({ value: { b: 'x' }, issues: [] });
    // Of no member: it stays as it was given.
    const stray = { d: null };
    expect(settled(union, stray).value).toBe(stray);
    expect(settled(union, stray).issues[0]).toBe('$: value matches none of the 3 allowed shapes');
    expect(settled({ anyOf: [entry, none] }, { note: null })).toEqual({
      value: {},
      issues: ['$.title: required property missing'],
    });
  });

  it('is nothing where another member of a union takes the value as it is', () => {
    const union: IParameterSchema = {
      anyOf: [
        { type: 'object', properties: { a: text } },
        { type: 'object', properties: { a: { anyOf: [text, none] } } },
      ],
    };
    const given = { a: null };
    expect(settled(union, given).value).toBe(given);
  });

  it('never sets a prototype', () => {
    const given = JSON.parse('{"title":"x","note":null,"__proto__":{"a":1}}') as object;
    const { value } = settled({ ...entry, additionalProperties: true }, given);
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
    expect(Object.keys(value as object)).toEqual(['title', '__proto__']);
  });
});

describe('how much work a value is', () => {
  /** A schema, and a value that is wrong only at the bottom of it. */
  function nested(
    levels: number,
    around: (schema: IParameterSchema) => IParameterSchema,
    bottom: [IParameterSchema, unknown],
  ): [IParameterSchema, unknown] {
    let [schema, value] = bottom;
    for (let level = 0; level < levels; level += 1) {
      schema = around({ type: 'object', properties: { in: schema } });
      value = { in: value };
    }
    return [schema, value];
  }
  const list: [IParameterSchema, unknown] = [
    { type: 'array', items: { type: 'integer' } },
    Array.from({ length: 500 }, () => 'x'),
  ];

  it('judges a deeply nested value in bounded work', () => {
    for (const around of [
      (schema: IParameterSchema) => ({ anyOf: [schema, none] }),
      (schema: IParameterSchema) => ({ anyOf: [schema, text] }),
      (schema: IParameterSchema) => ({ anyOf: [schema, none, text] }),
    ]) {
      const [schema, value] = nested(14, around, list);
      const wrong = settleAgainstJsonSchema(schema, value, '$', 2_000)?.issues ?? [];
      expect(wrong.filter((issue) => issue.endsWith('expected number, got string'))).toHaveLength(
        500,
      );
    }
  });

  it('says nothing of a value that takes more steps than it may', () => {
    const [schema, value] = nested(14, (part) => ({ anyOf: [part, none] }), list);
    expect(settleAgainstJsonSchema(schema, value, '$', 500)).toBeUndefined();
    const choices = {
      type: 'string' as const,
      enum: Array.from({ length: 9_000 }, (_, i) => `${i}`),
    };
    expect(settleAgainstJsonSchema(choices, 'x', '$', 100)).toBeUndefined();
    expect(settleAgainstJsonSchema({ ...text, maxLength: 5 }, 'x'.repeat(9_000), '$', 100)).toBe(
      undefined,
    );
    expect(settleAgainstJsonSchema(choices, '7', '$', 1_000)).toEqual({ value: '7', issues: [] });
  });

  it('takes a value with very many faults', () => {
    const items: IParameterSchema = { anyOf: Array.from({ length: 350 }, () => text) };
    const many = Array.from({ length: 350 }, () => 1);
    expect(validateAgainstJsonSchema({ type: 'array', items }, many, '$')).toHaveLength(350 * 351);
  });
});

it('a name in an issue is told only as far as it is short', () => {
  const given = { ['n'.repeat(3_000)]: 1 };
  const [issue = ''] = validateAgainstJsonSchema({ type: 'object', properties: {} }, given, '$');
  expect(issue).toMatch(/^\$\.n+\u2026: unexpected additional property$/);
  expect(issue.length).toBeLessThan(120);
});
