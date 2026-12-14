import { describe, expect, it } from 'vitest';

import { parseModelEffort } from './effort-resolution.js';

describe('model effort selection', () => {
  it('validates external values including auto', () => {
    expect(parseModelEffort('auto')).toBe('auto');
    expect(parseModelEffort('xhigh')).toBe('xhigh');
    expect(parseModelEffort(undefined)).toBeUndefined();
    expect(() => parseModelEffort('turbo', '--effort')).toThrow('Invalid --effort');
  });
});
