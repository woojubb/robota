import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearRegisteredModelPrices, registerModelPrices } from '@robota-sdk/agent-core';
import { calculateCost, formatTokens, formatUsd } from '../model-pricing.js';

describe('calculateCost', () => {
  beforeEach(() => {
    registerModelPrices(
      { id: 'mid-model', inputPerMillion: 3, outputPerMillion: 15 },
      { id: 'top-model', inputPerMillion: 5, outputPerMillion: 25 },
      {
        id: 'tiered-model',
        inputPerMillion: 0.1,
        outputPerMillion: 0.5,
        longPrompt: { aboveInputTokens: 100_000, inputPerMillion: 0.5, outputPerMillion: 2.5 },
      },
    );
  });
  afterEach(() => clearRegisteredModelPrices());

  it('returns exact cost for registered model', () => {
    const cost = calculateCost('mid-model', 1_000_000, 1_000_000);
    expect(cost).toBeCloseTo(3 + 15, 5);
  });

  it('returns exact cost for second registered model', () => {
    const cost = calculateCost('top-model', 1_000_000, 1_000_000);
    expect(cost).toBeCloseTo(5 + 25, 5);
  });

  it('calculates fractional token costs correctly', () => {
    const cost = calculateCost('mid-model', 45_000, 12_000);
    expect(cost).toBeDefined();
    expect(cost!).toBeCloseTo((45_000 / 1_000_000) * 3 + (12_000 / 1_000_000) * 15, 8);
  });

  it('leaves the cost of an unregistered variant unknown', () => {
    expect(calculateCost('mid-model-99', 1_000_000, 0)).toBeUndefined();
  });

  it('does not price totals for a model priced by one request prompt length', () => {
    expect(calculateCost('tiered-model', 150_000, 2_000)).toBeUndefined();
  });

  it.each(['deepseek-v3-turbo', 'deepseek/deepseek-v4.1-flash-1017'])(
    'leaves the cost of unregistered model %s unknown',
    (model) => {
      expect(calculateCost(model, 1_000_000, 0)).toBeUndefined();
    },
  );

  it('returns undefined for completely unknown model', () => {
    const cost = calculateCost('unknown-model-xyz-123', 1_000, 1_000);
    expect(cost).toBeUndefined();
  });

  it('returns zero cost when both token counts are zero', () => {
    const cost = calculateCost('mid-model', 0, 0);
    expect(cost).toBe(0);
  });
});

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
