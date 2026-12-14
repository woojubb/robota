import { describe, expect, it } from 'vitest';
import { estimateCallCost, readCallUsage } from '@robota-sdk/agent-core';

import { ANTHROPIC_TABLES } from '../models.js';

import type { IModelPrice } from '@robota-sdk/agent-core';

const TABLE = ANTHROPIC_TABLES.price?.models ?? {};

const lookup = (id: string): IModelPrice | undefined =>
  Object.hasOwn(TABLE, id) ? TABLE[id] : undefined;

/** USD of one request priced from the vendor table, in whole micro-USD like a stated cost. */
function usd(
  model: string,
  input: number,
  output: number,
  cache: { cacheReadTokens?: number; cacheWriteTokens?: number } = {},
): number | undefined {
  const cost = estimateCallCost(
    lookup(model),
    readCallUsage({
      promptTokens: input,
      completionTokens: output,
      totalTokens: input + output,
      ...cache,
    }),
  );
  return cost.status === 'unknown' ? undefined : cost.amountMicroUsd / 1_000_000;
}

describe('Anthropic model prices', () => {
  it('does not borrow a family price for an unlisted Claude model', () => {
    for (const model of ['claude-sonnet-99-99', 'claude-opus-6', 'anthropic/claude-haiku-5.5']) {
      expect(lookup(model)).toBeUndefined();
      expect(usd(model, 1_591, 117)).toBeUndefined();
    }
  });

  describe('table', () => {
    it.each([
      ['claude-fable-5-2', 8, 40],
      ['claude-fable-5-1', 10, 50],
      ['claude-fable-5', 10, 50],
      ['claude-opus-5-5', 4, 20],
      ['claude-opus-5', 5, 25],
      ['claude-opus-4-8', 5, 25],
      ['claude-opus-4-7', 5, 25],
      ['claude-opus-4-6', 5, 25],
      ['claude-opus-4-5', 5, 25],
      ['claude-opus-4-5-20251101', 5, 25],
      ['claude-sonnet-5-5', 2, 10],
      ['claude-sonnet-5', 2, 10],
      ['claude-sonnet-4-6', 3, 15],
      ['claude-sonnet-4-5', 3, 15],
      ['claude-sonnet-4-5-20250929', 3, 15],
      ['claude-haiku-4-5', 1, 5],
      ['claude-haiku-4-5-20251001', 1, 5],
    ])('prices %s at %d / %d per million', (model, input, output) => {
      expect(lookup(model)).toMatchObject({
        inputPerMillion: input,
        outputPerMillion: output,
      });
    });

    it.each([
      ['claude-fable-5-2', 0.2, 10],
      ['claude-fable-5-1', 0.25, 12.5],
      ['claude-fable-5', 1, 12.5],
      ['claude-opus-5-5', 0.2, 5],
      ['claude-opus-5', 0.5, 6.25],
      ['claude-opus-4-8', 0.5, 6.25],
      ['claude-opus-4-7', 0.5, 6.25],
      ['claude-opus-4-6', 0.5, 6.25],
      ['claude-opus-4-5', 0.5, 6.25],
      ['claude-opus-4-5-20251101', 0.5, 6.25],
      ['claude-sonnet-5-5', 0.1, 2.5],
      ['claude-sonnet-5', 0.2, 2.5],
      ['claude-sonnet-4-6', 0.3, 3.75],
      ['claude-sonnet-4-5', 0.3, 3.75],
      ['claude-sonnet-4-5-20250929', 0.3, 3.75],
      ['claude-haiku-4-5', 0.1, 1.25],
      ['claude-haiku-4-5-20251001', 0.1, 1.25],
    ])('declares %s cache rates: read %d, write %d per million', (model, read, write) => {
      expect(lookup(model)).toMatchObject({
        cacheReadPerMillion: read,
        cacheWritePerMillion: write,
      });
    });

    it('prices a cached call at the cache rates', () => {
      // 1,000 prompt tokens: 100 uncached, 800 read from the cache, 100 written to it.
      expect(
        usd('claude-sonnet-4-5', 1_000, 200, {
          cacheReadTokens: 800,
          cacheWriteTokens: 100,
        }),
      ).toBeCloseTo((100 * 3 + 800 * 0.3 + 100 * 3.75 + 200 * 15) / 1_000_000, 5);
    });

    it('prices Claude 5 models at their table rates', () => {
      expect(usd('claude-opus-5-5', 1_000_000, 1_000_000)).toBeCloseTo(24, 5);
      expect(usd('claude-sonnet-5-5', 1_000_000, 1_000_000)).toBeCloseTo(12, 5);
    });

    it('keeps Haiku 5.5 base rates at the prompt-length boundary', () => {
      expect(usd('claude-haiku-5-5', 100_000, 10_000)).toBeCloseTo(
        (100_000 / 1_000_000) * 0.1 + (10_000 / 1_000_000) * 0.5,
        8,
      );
    });

    it('prices Haiku 5.5 at the long-prompt rates above the boundary', () => {
      expect(usd('claude-haiku-5-5', 100_001, 10_000)).toBeCloseTo(
        (100_001 / 1_000_000) * 0.5 + (10_000 / 1_000_000) * 2.5,
        5,
      );
    });

    it('prices a cached Haiku 5.5 call at the base or the long-prompt cache rates', () => {
      expect(
        usd('claude-haiku-5-5', 100_000, 1_000, {
          cacheReadTokens: 80_000,
          cacheWriteTokens: 10_000,
        }),
      ).toBeCloseTo((10_000 * 0.1 + 80_000 * 0.01 + 10_000 * 0.125 + 1_000 * 0.5) / 1_000_000, 5);
      expect(
        usd('claude-haiku-5-5', 200_000, 1_000, {
          cacheReadTokens: 150_000,
          cacheWriteTokens: 20_000,
        }),
      ).toBeCloseTo((30_000 * 0.5 + 150_000 * 0.05 + 20_000 * 0.625 + 1_000 * 2.5) / 1_000_000, 5);
    });
  });
});
