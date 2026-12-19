import { isDeepStrictEqual } from 'node:util';

import { describe, expect, it } from 'vitest';

import { sameData } from '../same-data.js';

describe('comparing records by value', () => {
  const cases: readonly [string, unknown, unknown][] = [
    ['equal primitives', 'a', 'a'],
    ['different primitives', 1, 2],
    ['a number and its text', 1, '1'],
    ['not a number against itself', Number.NaN, Number.NaN],
    ['zero against minus zero', 0, -0],
    ['equal nested records', { a: [1, { b: 'x' }], c: null }, { c: null, a: [1, { b: 'x' }] }],
    ['a different nested value', { a: [1, { b: 'x' }] }, { a: [1, { b: 'y' }] }],
    ['an extra property', { a: 1 }, { a: 1, b: 2 }],
    ['a missing property', { a: 1, b: 2 }, { a: 1 }],
    ['a property holding undefined against none', { a: undefined }, {}],
    ['an array against an object', [], {}],
    ['arrays of different length', [1, 2], [1]],
    ['arrays in a different order', [1, 2], [2, 1]],
    ['an empty array against a hole', new Array(1), []],
    ['null against an empty record', null, {}],
    ['undefined against null', undefined, null],
  ];
  it.each(cases)('says the same as the strict comparison of Node for %s', (_name, a, b) => {
    expect(sameData(a, b)).toBe(isDeepStrictEqual(a, b));
  });
});
