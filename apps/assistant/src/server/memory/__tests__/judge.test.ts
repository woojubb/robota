import { describe, expect, it } from 'vitest';

import { isPrivate } from '../judge';
import korean from './__fixtures__/korean.json';

describe('what is kept only when the person asks for it', () => {
  it.each(korean.private)('health, faith, politics and the like: %s', (text) => {
    expect(isPrivate(text)).toBe(true);
  });
  it.each(korean.notPrivate)('not what only looks like it: %s', (text) => {
    expect(isPrivate(text)).toBe(false);
  });
});
