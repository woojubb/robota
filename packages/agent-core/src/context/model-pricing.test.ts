import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MODEL_PRICES } from '../index.js';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../utils/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() }),
}));

import {
  calculateModelCost,
  clearRegisteredModelPrices,
  estimateBlendedCostPer1000,
  lookupModelPrice,
  registerModelPrices,
} from './model-pricing.js';

const PLAIN = { id: 'test-model', inputPerMillion: 2, outputPerMillion: 10 };
const TIERED = {
  id: 'tiered-model',
  inputPerMillion: 0.1,
  outputPerMillion: 0.5,
  longPrompt: { aboveInputTokens: 100_000, inputPerMillion: 0.5, outputPerMillion: 2.5 },
};

const CACHED = {
  id: 'cached-model',
  inputPerMillion: 2,
  outputPerMillion: 10,
  cacheReadPerMillion: 0.2,
  cacheWritePerMillion: 2.5,
};
const CACHED_TIERED = {
  id: 'cached-tiered-model',
  inputPerMillion: 1,
  outputPerMillion: 5,
  cacheReadPerMillion: 0.1,
  cacheWritePerMillion: 1.25,
  longPrompt: {
    aboveInputTokens: 100_000,
    inputPerMillion: 2,
    outputPerMillion: 8,
    cacheReadPerMillion: 0.5,
    cacheWritePerMillion: 2.5,
  },
};

beforeEach(() => {
  clearRegisteredModelPrices();
  warn.mockClear();
});
afterEach(() => clearRegisteredModelPrices());

describe('an unregistered model', () => {
  it('has no price anywhere', () => {
    expect(lookupModelPrice('test-model')).toBeUndefined();
    expect(lookupModelPrice('constructor')).toBeUndefined();
    expect(calculateModelCost('test-model', 1_000, 1_000)).toBeUndefined();
    expect(estimateBlendedCostPer1000('test-model')).toBeUndefined();
  });
});

describe('a registered model', () => {
  beforeEach(() => registerModelPrices(PLAIN, TIERED));

  it('resolves its price', () => {
    expect(lookupModelPrice('test-model')).toEqual(PLAIN);
  });

  it('exposes exact registrations through the older SDK export', () => {
    expect(Object.hasOwn(MODEL_PRICES, PLAIN.id)).toBe(true);
    expect(MODEL_PRICES[PLAIN.id]).toEqual(PLAIN);
    clearRegisteredModelPrices();
    expect(Object.hasOwn(MODEL_PRICES, PLAIN.id)).toBe(false);
  });

  it('computes input and output cost', () => {
    expect(calculateModelCost('test-model', 45_000, 12_000)).toBeCloseTo(
      (45_000 / 1_000_000) * 2 + (12_000 / 1_000_000) * 10,
      8,
    );
  });

  it('keeps the base rates for a request at the prompt-length boundary', () => {
    expect(calculateModelCost('tiered-model', 100_000, 10_000)).toBeCloseTo(
      (100_000 / 1_000_000) * 0.1 + (10_000 / 1_000_000) * 0.5,
      8,
    );
  });

  it('prices input and output at the tier rates once the prompt exceeds the boundary', () => {
    expect(calculateModelCost('tiered-model', 100_001, 10_000)).toBeCloseTo(
      (100_001 / 1_000_000) * 0.5 + (10_000 / 1_000_000) * 2.5,
      8,
    );
  });

  it('blends at the base rates, ignoring the tier', () => {
    expect(estimateBlendedCostPer1000('test-model')).toBeCloseTo(0.006, 10);
    expect(estimateBlendedCostPer1000('tiered-model')).toBeCloseTo((0.1 + 0.5) / 2 / 1000, 10);
  });
});

describe('prompt-cache pricing', () => {
  beforeEach(() => registerModelPrices(PLAIN, CACHED, CACHED_TIERED));

  it('prices cache reads and writes at the declared rates and the rest at the input rate', () => {
    const cost = calculateModelCost('cached-model', 10_000, 1_000, {
      cacheReadTokens: 6_000,
      cacheWriteTokens: 1_000,
    });
    expect(cost).toBeCloseTo((3_000 * 2 + 6_000 * 0.2 + 1_000 * 2.5 + 1_000 * 10) / 1_000_000, 10);
  });

  it('bills a part with no declared cache rate at the input rate', () => {
    expect(
      calculateModelCost('test-model', 10_000, 1_000, {
        cacheReadTokens: 6_000,
        cacheWriteTokens: 500,
      }),
    ).toBeCloseTo(calculateModelCost('test-model', 10_000, 1_000) as number, 10);
  });

  it('prices a cached request at the tier rates once the whole prompt exceeds the boundary', () => {
    const cost = calculateModelCost('cached-tiered-model', 200_000, 1_000, {
      cacheReadTokens: 150_000,
      cacheWriteTokens: 10_000,
    });
    expect(cost).toBeCloseTo(
      (40_000 * 2 + 150_000 * 0.5 + 10_000 * 2.5 + 1_000 * 8) / 1_000_000,
      10,
    );
    const base = calculateModelCost('cached-tiered-model', 100_000, 1_000, {
      cacheReadTokens: 90_000,
    });
    expect(base).toBeCloseTo((10_000 * 1 + 90_000 * 0.1 + 1_000 * 5) / 1_000_000, 10);
  });

  it('has no price when the cache parts exceed the prompt', () => {
    expect(
      calculateModelCost('cached-model', 1_000, 10, {
        cacheReadTokens: 600,
        cacheWriteTokens: 401,
      }),
    ).toBeUndefined();
  });

  it('has no price for negative or non-finite counts', () => {
    expect(calculateModelCost('cached-model', 1_000, 10, { cacheReadTokens: -1 })).toBeUndefined();
    expect(
      calculateModelCost('cached-model', 1_000, 10, { cacheWriteTokens: Number.NaN }),
    ).toBeUndefined();
    expect(calculateModelCost('cached-model', Number.NaN, 10)).toBeUndefined();
    expect(calculateModelCost('cached-model', 1_000, -5)).toBeUndefined();
  });
});

describe('re-registration', () => {
  it('says nothing for identical values', () => {
    registerModelPrices(PLAIN, TIERED);
    registerModelPrices({ ...PLAIN }, { ...TIERED, longPrompt: { ...TIERED.longPrompt } });
    expect(warn).not.toHaveBeenCalled();
  });

  it('says nothing for identical cache rates', () => {
    registerModelPrices(CACHED_TIERED);
    registerModelPrices({ ...CACHED_TIERED, longPrompt: { ...CACHED_TIERED.longPrompt } });
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns when only a cache rate differs, in the base rates or in the tier', () => {
    registerModelPrices(CACHED_TIERED);
    registerModelPrices({ ...CACHED_TIERED, cacheReadPerMillion: 0.2 });
    expect(warn).toHaveBeenCalledTimes(1);
    registerModelPrices({
      ...CACHED_TIERED,
      cacheReadPerMillion: 0.2,
      longPrompt: { ...CACHED_TIERED.longPrompt, cacheWritePerMillion: 3 },
    });
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('warns once for a conflicting price and the later registration wins', () => {
    registerModelPrices(PLAIN);
    registerModelPrices({ ...PLAIN, inputPerMillion: 3 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(lookupModelPrice('test-model')?.inputPerMillion).toBe(3);
  });

  it('warns when only the prompt-length tier differs', () => {
    registerModelPrices(TIERED);
    registerModelPrices({ ...TIERED, longPrompt: undefined });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(lookupModelPrice('tiered-model')?.longPrompt).toBeUndefined();
  });
});

describe('clearRegisteredModelPrices', () => {
  it('forgets every registered price', () => {
    registerModelPrices(PLAIN);
    clearRegisteredModelPrices();
    expect(lookupModelPrice('test-model')).toBeUndefined();
  });
});
