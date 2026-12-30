import { describe, expect, it } from 'vitest';
import { isUniversalObject } from './universal-value.js';

describe('isUniversalObject', () => {
  it('excludes other universal value kinds before decoding record fields', () => {
    for (const value of [null, undefined, false, 0, 'x', [], new Date(0)]) {
      expect(isUniversalObject(value)).toBe(false);
    }
    expect(isUniversalObject({})).toBe(true);
    expect(isUniversalObject(Object.create(null))).toBe(true);
  });
});
