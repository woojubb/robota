import { describe, expect, it } from 'vitest';
import { formatTokens, formatUsd } from '../model-pricing.js';

describe('formatUsd', () => {
  it('formats small amounts with 4 decimal places', () => {
    expect(formatUsd(0.0043)).toBe('$0.0043');
  });

  it('formats sub-dollar amounts with 3 decimal places', () => {
    expect(formatUsd(0.187)).toBe('$0.187');
  });

  it('formats dollar+ amounts with 2 decimal places', () => {
    expect(formatUsd(1.24)).toBe('$1.24');
  });
});

describe('formatTokens', () => {
  it('formats token counts with comma separators', () => {
    expect(formatTokens(45000)).toBe('45,000');
  });

  it('formats small counts without separator', () => {
    expect(formatTokens(999)).toBe('999');
  });
});
