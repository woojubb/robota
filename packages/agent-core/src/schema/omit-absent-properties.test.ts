import { describe, expect, it } from 'vitest';

import { omitAbsentProperties } from './omit-absent-properties';

import type { IParameterSchema } from '../interfaces/tool-schema';

const text: IParameterSchema = { type: 'string' };
const entry: IParameterSchema = {
  type: 'object',
  properties: {
    title: text,
    note: text,
    ends: { anyOf: [text, { type: 'null' }] },
    repeat: { type: 'object', properties: { every: text, days: { type: 'array' } } },
  },
  required: ['title'],
};

describe('what a value leaves out by its schema', () => {
  it('is a property that is not required and written as null, at every depth', () => {
    expect(
      omitAbsentProperties(entry, { title: 'x', note: null, repeat: { every: 'day', days: null } }),
    ).toEqual({ title: 'x', repeat: { every: 'day' } });
    const list: IParameterSchema = { type: 'array', items: entry };
    expect(omitAbsentProperties(list, [{ title: 'x', note: null }, 7])).toEqual([
      { title: 'x' },
      7,
    ]);
    const map: IParameterSchema = { type: 'object', additionalProperties: entry };
    expect(omitAbsentProperties(map, { a: { title: 'x', note: null } })).toEqual({
      a: { title: 'x' },
    });
  });

  it('is not a null that is required, or that the schema allows as a value', () => {
    const given = { title: null, ends: null };
    expect(omitAbsentProperties(entry, given)).toBe(given);
  });

  it('is nothing in a value that leaves nothing out, which stays the very same', () => {
    const given = { title: 'x', repeat: { every: 'day' }, made: 'up' };
    expect(omitAbsentProperties(entry, given)).toBe(given);
    for (const value of ['x', 7, null, undefined, [1]])
      expect(omitAbsentProperties(entry, value)).toBe(value);
  });

  it('is judged by the member of a union that the value is of', () => {
    const union: IParameterSchema = {
      anyOf: [
        { type: 'null' },
        { type: 'object', properties: { a: text, c: text }, required: ['a'] },
        { type: 'object', properties: { b: text, c: text }, required: ['b'] },
      ],
    };
    expect(omitAbsentProperties(union, { b: 'x', c: null })).toEqual({ b: 'x' });
    // Of no member: it stays as it was given, for whoever judges it.
    expect(omitAbsentProperties(union, { d: null })).toEqual({ d: null });
    const nullable: IParameterSchema = { anyOf: [entry, { type: 'null' }] };
    expect(omitAbsentProperties(nullable, { note: null })).toEqual({});
  });

  it('is what nobody declared too, where that is asked for and the schema says nothing of it', () => {
    const undeclared = { undeclared: true };
    const given = { title: 'x', made: 'up', constructor: 1, repeat: { every: 'day', made: 'up' } };
    expect(omitAbsentProperties(entry, given, undeclared)).toEqual({
      title: 'x',
      repeat: { every: 'day' },
    });
    const says = (additionalProperties: IParameterSchema['additionalProperties']) =>
      omitAbsentProperties(
        { type: 'object', properties: { a: text }, additionalProperties },
        { a: 'x', made: 'up' },
        undeclared,
      );
    for (const said of [true, false, text]) expect(says(said)).toEqual({ a: 'x', made: 'up' });
    expect(omitAbsentProperties({ type: 'object' }, { made: 'up' }, undeclared)).toEqual({
      made: 'up',
    });
  });

  it('keeps all it can of a value that fits more than one member of a union', () => {
    const union: IParameterSchema = {
      anyOf: [
        { type: 'object', properties: { a: text }, required: ['a'] },
        { type: 'object', properties: { a: text, b: text }, required: ['a', 'b'] },
      ],
    };
    const given = { a: 'x', b: 'y' };
    expect(omitAbsentProperties(union, given, { undeclared: true })).toEqual(given);
    expect(omitAbsentProperties(union, { ...given, c: 1 }, { undeclared: true })).toEqual({
      a: 'x',
    });
  });

  it('never sets a prototype', () => {
    const given = JSON.parse('{"title":"x","note":null,"__proto__":{"a":1}}') as object;
    const settled = omitAbsentProperties({ ...entry, additionalProperties: true }, given);
    expect(Object.getPrototypeOf(settled)).toBe(Object.prototype);
    expect(Object.keys(settled as object)).toEqual(['title', '__proto__']);
  });
});
