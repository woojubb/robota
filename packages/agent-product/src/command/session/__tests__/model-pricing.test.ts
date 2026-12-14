import { describe, expect, it } from 'vitest';
import { formatTokens } from '../model-pricing.js';

describe('formatTokens', () => {
  it('formats token counts with comma separators', () => {
    expect(formatTokens(45000)).toBe('45,000');
  });

  it('formats small counts without separator', () => {
    expect(formatTokens(999)).toBe('999');
  });
});
