import { describe, expect, it } from 'vitest';

import { isPrivate, isSecret } from '../judge';
import korean from './__fixtures__/korean.json';

describe('what may not be kept', () => {
  it.each(korean.secrets)('a secret with its value: %s', (text) => {
    expect(isSecret(text)).toBe(true);
  });
  it.each(korean.notSecrets)('but not what only speaks of one: %s', (text) => {
    expect(isSecret(text)).toBe(false);
  });
});

describe('what is kept only when the person asks for it', () => {
  it.each(korean.private)('health, faith, politics and the like: %s', (text) => {
    expect(isPrivate(text)).toBe(true);
  });
  it.each(korean.notPrivate)('not what only looks like it: %s', (text) => {
    expect(isPrivate(text)).toBe(false);
  });
});
