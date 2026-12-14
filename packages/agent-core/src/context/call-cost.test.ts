import { describe, expect, it } from 'vitest';

import {
  estimateCallCost,
  foldCalls,
  foldCallsByModel,
  foldCosts,
  isMicroUsdAmount,
  isTokenCount,
  readCallUsage,
  readCostTotal,
} from './call-cost';
import * as entry from '../index.js';

import type { IModelPrice } from './call-cost';
import type { TProviderCallObservation } from '../interfaces/provider-call-observation';
import type { TProviderCallCost } from '../interfaces/provider-settlement';

describe('isTokenCount and isMicroUsdAmount', () => {
  it.each([
    [0, true],
    [7, true],
    [Number.MAX_SAFE_INTEGER, true],
    [-1, false],
    [1.5, false],
    [Number.MAX_SAFE_INTEGER + 1, false],
    [Number.NaN, false],
    [Number.POSITIVE_INFINITY, false],
    ['3', false],
    [null, false],
    [undefined, false],
  ])('%s is %s', (value, expected) => {
    expect(isTokenCount(value)).toBe(expected);
    expect(isMicroUsdAmount(value)).toBe(expected);
  });

  it('is exported from the package entry', () => {
    expect(entry.isTokenCount).toBe(isTokenCount);
    expect(entry.readCallUsage).toBe(readCallUsage);
    expect(entry.foldCosts).toBe(foldCosts);
    expect(entry.estimateCallCost).toBe(estimateCallCost);
  });

  it('exports no shared model price registry', () => {
    for (const name of [
      'registerModelPrices',
      'clearRegisteredModelPrices',
      'lookupModelPrice',
      'calculateModelCost',
      'MODEL_PRICES',
    ]) {
      expect(Object.hasOwn(entry, name), name).toBe(false);
    }
  });
});

describe('readCallUsage', () => {
  it.each([
    {
      name: 'a consistent triple',
      input: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      expected: { provenance: 'complete', promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    },
    {
      name: 'a consistent triple with cache parts inside the prompt',
      input: {
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        cacheReadTokens: 6,
        cacheWriteTokens: 4,
      },
      expected: {
        provenance: 'complete',
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        cacheReadTokens: 6,
        cacheWriteTokens: 4,
      },
    },
    {
      name: 'zeros',
      input: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      expected: { provenance: 'complete', promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    },
    {
      name: 'a total that disagrees',
      input: { promptTokens: 10, completionTokens: 5, totalTokens: 16 },
      expected: { provenance: 'partial', promptTokens: 10, completionTokens: 5, totalTokens: 16 },
    },
    {
      name: 'a missing total',
      input: { promptTokens: 10, completionTokens: 5 },
      expected: { provenance: 'partial', promptTokens: 10, completionTokens: 5 },
    },
    {
      name: 'cache parts that exceed the prompt',
      input: {
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        cacheReadTokens: 8,
        cacheWriteTokens: 3,
      },
      expected: {
        provenance: 'partial',
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        cacheReadTokens: 8,
        cacheWriteTokens: 3,
      },
    },
    {
      name: 'an invalid cache count is not carried',
      input: { promptTokens: 10, completionTokens: 5, totalTokens: 15, cacheReadTokens: -1 },
      expected: { provenance: 'partial', promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    },
    {
      name: 'the incomplete flag',
      input: { promptTokens: 10, completionTokens: 5, totalTokens: 15, incomplete: true },
      expected: { provenance: 'partial', promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    },
    {
      name: 'a stored partial value is never upgraded to complete',
      input: { provenance: 'partial', promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      expected: { provenance: 'partial', promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    },
    {
      name: 'only the individually valid counts',
      input: { promptTokens: 10, completionTokens: 1.5, totalTokens: '15' },
      expected: { provenance: 'partial', promptTokens: 10 },
    },
    {
      name: 'a sum beyond the safe integers',
      input: {
        promptTokens: 1,
        completionTokens: Number.MAX_SAFE_INTEGER,
        totalTokens: Number.MAX_SAFE_INTEGER,
      },
      expected: {
        provenance: 'partial',
        promptTokens: 1,
        completionTokens: Number.MAX_SAFE_INTEGER,
        totalTokens: Number.MAX_SAFE_INTEGER,
      },
    },
    { name: 'an empty object', input: {}, expected: { provenance: 'absent' } },
    {
      name: 'no valid count',
      input: { promptTokens: -1, totalTokens: 'x' },
      expected: { provenance: 'absent' },
    },
    {
      name: 'the incomplete flag alone',
      input: { incomplete: true },
      expected: { provenance: 'absent' },
    },
    { name: 'null', input: null, expected: { provenance: 'absent' } },
    { name: 'a string', input: 'promptTokens', expected: { provenance: 'absent' } },
    { name: 'a number', input: 12, expected: { provenance: 'absent' } },
    { name: 'undefined', input: undefined, expected: { provenance: 'absent' } },
  ])('reads $name', ({ input, expected }) => {
    expect(readCallUsage(input)).toEqual(expected);
  });

  it('never throws on a hostile object', () => {
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('boom');
        },
      },
    );
    expect(readCallUsage(hostile)).toEqual({ provenance: 'absent' });
  });
});

const estimated = (amountMicroUsd: number): TProviderCallCost => ({
  status: 'estimated',
  amountMicroUsd,
});
const billed = (amountMicroUsd: number): TProviderCallCost => ({
  status: 'billed',
  amountMicroUsd,
});
const unknownCall: TProviderCallCost = { status: 'unknown', reason: 'no-rate' };

describe('foldCosts', () => {
  it.each([
    { name: 'nothing', parts: [], expected: { status: 'unknown' } },
    {
      name: 'only unknown calls',
      parts: [unknownCall, unknownCall],
      expected: { status: 'unknown', unpriced: 2 },
    },
    {
      name: 'billed parts',
      parts: [billed(5), billed(7)],
      expected: { status: 'billed', amountMicroUsd: 12 },
    },
    {
      name: 'billed and estimated parts',
      parts: [billed(5), estimated(7)],
      expected: { status: 'estimated', amountMicroUsd: 12 },
    },
    {
      name: 'priced parts beside an unknown call',
      parts: [billed(5), unknownCall],
      expected: { status: 'billed', amountMicroUsd: 5, unpriced: 1 },
    },
    {
      name: 'a part that is not a micro-USD amount',
      parts: [billed(5), { status: 'billed', amountMicroUsd: -3 } as TProviderCallCost],
      expected: { status: 'billed', amountMicroUsd: 5, unpriced: 1 },
    },
    {
      name: 'a sum past the safe integers',
      parts: [billed(Number.MAX_SAFE_INTEGER), billed(1)],
      expected: { status: 'billed', amountMicroUsd: Number.MAX_SAFE_INTEGER, unpriced: 1 },
    },
  ])('folds $name', ({ parts, expected }) => {
    expect(foldCosts(parts)).toEqual(expected);
  });

  it('keeps the unpriced count when totals fold into totals', () => {
    const turnOne = foldCosts([billed(10), unknownCall]);
    const turnTwo = foldCosts([estimated(4), unknownCall, unknownCall]);
    const turnThree = foldCosts([unknownCall]);
    const report = foldCosts([turnOne, turnTwo, turnThree, billed(1)]);
    expect(report).toEqual({ status: 'estimated', amountMicroUsd: 15, unpriced: 4 });
    expect(foldCosts([report, unknownCall])).toEqual({
      status: 'estimated',
      amountMicroUsd: 15,
      unpriced: 5,
    });
    expect(foldCosts([foldCosts([unknownCall]), foldCosts([unknownCall])])).toEqual({
      status: 'unknown',
      unpriced: 2,
    });
  });

  it('accepts any iterable', () => {
    function* parts(): Generator<TProviderCallCost> {
      yield billed(2);
      yield billed(3);
    }
    expect(foldCosts(parts())).toEqual({ status: 'billed', amountMicroUsd: 5 });
  });
});

describe('readCostTotal', () => {
  it.each([
    [
      { status: 'billed', amountMicroUsd: 9 },
      { status: 'billed', amountMicroUsd: 9 },
    ],
    [
      { status: 'estimated', amountMicroUsd: 9, unpriced: 2 },
      { status: 'estimated', amountMicroUsd: 9, unpriced: 2 },
    ],
    [
      { status: 'billed', amountMicroUsd: 9, unpriced: 0 },
      { status: 'billed', amountMicroUsd: 9 },
    ],
    [
      { status: 'unknown', unpriced: 3 },
      { status: 'unknown', unpriced: 3 },
    ],
    [{ status: 'billed', amountMicroUsd: -1 }, { status: 'unknown' }],
    [{ status: 'billed', amountMicroUsd: 1.5 }, { status: 'unknown' }],
    [{ status: 'billed' }, { status: 'unknown' }],
    [{ status: 'free', amountMicroUsd: 1 }, { status: 'unknown' }],
    [
      { status: 'billed', amountMicroUsd: 4, unpriced: -1 },
      { status: 'billed', amountMicroUsd: 4 },
    ],
    ['billed', { status: 'unknown' }],
    [null, { status: 'unknown' }],
    [undefined, { status: 'unknown' }],
  ])('reads %j', (input, expected) => {
    expect(readCostTotal(input)).toEqual(expected);
  });
});

describe('estimateCallCost', () => {
  const price: IModelPrice = {
    inputPerMillion: 3,
    outputPerMillion: 15,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
    longPrompt: {
      aboveInputTokens: 200_000,
      inputPerMillion: 6,
      outputPerMillion: 22.5,
      cacheReadPerMillion: 0.6,
      cacheWritePerMillion: 7.5,
    },
  };
  const complete = (
    promptTokens: number,
    completionTokens: number,
    cache: { cacheReadTokens?: number; cacheWriteTokens?: number } = {},
  ) =>
    readCallUsage({
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      ...cache,
    });

  it('prices a call in whole micro-USD', () => {
    expect(estimateCallCost(price, complete(1000, 100))).toEqual({
      status: 'estimated',
      amountMicroUsd: 4500,
    });
  });

  it('rounds a fraction of a micro-USD up, once, for the whole call', () => {
    // 1 prompt token at 0.3 per million is 0.3 micro-USD, and 1 completion token at 0.3 is another.
    // Rounded per part that would be 2; rounded once on the 0.6 sum it is 1.
    const cheap: IModelPrice = { inputPerMillion: 0.3, outputPerMillion: 0.3 };
    expect(estimateCallCost(cheap, complete(1, 1))).toEqual({
      status: 'estimated',
      amountMicroUsd: 1,
    });
    expect(estimateCallCost(cheap, complete(0, 0))).toEqual({
      status: 'estimated',
      amountMicroUsd: 0,
    });
    expect(estimateCallCost(cheap, complete(1, 0))).toEqual({
      status: 'estimated',
      amountMicroUsd: 1,
    });
  });

  it('does not add a micro-USD for binary floating-point noise', () => {
    // 0.07 * 100 is 7.000000000000001 in floating point, whose naive ceiling is 8.
    expect(Math.ceil(0.07 * 100)).toBe(8);
    const cheap: IModelPrice = { inputPerMillion: 0.07, outputPerMillion: 0 };
    expect(estimateCallCost(cheap, complete(100, 0))).toEqual({
      status: 'estimated',
      amountMicroUsd: 7,
    });
  });

  it('bills cache reads and writes at their rates and the rest of the prompt at the input rate', () => {
    // 100 fresh * 3 + 800 read * 0.3 + 100 write * 3.75 + 50 out * 15
    expect(
      estimateCallCost(price, complete(1000, 50, { cacheReadTokens: 800, cacheWriteTokens: 100 })),
    ).toEqual({ status: 'estimated', amountMicroUsd: 300 + 240 + 375 + 750 });
  });

  it('bills a cache part at the input rate when the price declares no cache rate', () => {
    const plain: IModelPrice = { inputPerMillion: 2, outputPerMillion: 4 };
    expect(estimateCallCost(plain, complete(10, 1, { cacheReadTokens: 6 }))).toEqual({
      status: 'estimated',
      amountMicroUsd: 10 * 2 + 4,
    });
  });

  it('uses the long-prompt tier only above its threshold', () => {
    expect(estimateCallCost(price, complete(200_000, 10))).toEqual({
      status: 'estimated',
      amountMicroUsd: 200_000 * 3 + 10 * 15,
    });
    expect(estimateCallCost(price, complete(200_001, 10, { cacheReadTokens: 100_000 }))).toEqual({
      status: 'estimated',
      amountMicroUsd: 660_231,
    });
  });

  it('has no rate without a price or with an unusable one', () => {
    expect(estimateCallCost(undefined, complete(1, 1))).toEqual({
      status: 'unknown',
      reason: 'no-rate',
    });
    expect(estimateCallCost({ inputPerMillion: -1, outputPerMillion: 1 }, complete(1, 1))).toEqual({
      status: 'unknown',
      reason: 'no-rate',
    });
    expect(
      estimateCallCost({ inputPerMillion: Number.NaN, outputPerMillion: 1 }, complete(1, 1)),
    ).toEqual({ status: 'unknown', reason: 'no-rate' });
  });

  it('is unknown when the usage is not complete', () => {
    const incomplete = { status: 'unknown', reason: 'usage-incomplete' };
    expect(
      estimateCallCost(price, readCallUsage({ promptTokens: 10, completionTokens: 5 })),
    ).toEqual(incomplete);
    expect(estimateCallCost(price, { provenance: 'absent' })).toEqual(incomplete);
    expect(
      estimateCallCost(
        price,
        readCallUsage({ promptTokens: 10, completionTokens: 5, totalTokens: 15, incomplete: true }),
      ),
    ).toEqual(incomplete);
  });

  it('reports a missing price before incomplete usage', () => {
    expect(estimateCallCost(undefined, { provenance: 'absent' })).toEqual({
      status: 'unknown',
      reason: 'no-rate',
    });
  });

  describe('units that are not tokens', () => {
    const withSearch: IModelPrice = { ...price, unitRates: { webSearch: 0.01 } };

    it('is unknown when an observed unit has no rate', () => {
      const unpriced = { status: 'unknown', reason: 'unit-unpriced' };
      expect(estimateCallCost(price, complete(1000, 100), { webSearch: 2 })).toEqual(unpriced);
      expect(estimateCallCost(withSearch, complete(1000, 100), { other: 1 })).toEqual(unpriced);
      expect(
        estimateCallCost({ ...price, unitRates: { webSearch: -1 } }, complete(1, 1), {
          webSearch: 1,
        }),
      ).toEqual(unpriced);
      expect(
        estimateCallCost({ ...price, unitRates: { webSearch: Number.NaN } }, complete(1, 1), {
          webSearch: 1,
        }),
      ).toEqual(unpriced);
      // A name inherited from Object.prototype is not a rate.
      expect(estimateCallCost(withSearch, complete(1, 1), { toString: 1 })).toEqual(unpriced);
    });

    it('adds count times rate to the one rounded sum', () => {
      // 1000 * 3 + 100 * 15 = 4500 micro-USD of tokens; 2 searches at 0.01 USD are 20000 micro-USD.
      expect(estimateCallCost(withSearch, complete(1000, 100), { webSearch: 2 })).toEqual({
        status: 'estimated',
        amountMicroUsd: 24_500,
      });
      // A fraction of a micro-USD from tokens and units rounds up once over the sum.
      const cheap: IModelPrice = {
        inputPerMillion: 0.3,
        outputPerMillion: 0.3,
        unitRates: { call: 0.0000003 },
      };
      expect(estimateCallCost(cheap, complete(1, 0), { call: 1 })).toEqual({
        status: 'estimated',
        amountMicroUsd: 1,
      });
    });

    it('needs no rate for a unit counted zero, and ignores an absent units argument', () => {
      expect(estimateCallCost(price, complete(1000, 100), { webSearch: 0 })).toEqual({
        status: 'estimated',
        amountMicroUsd: 4500,
      });
      expect(estimateCallCost(withSearch, complete(1000, 100), {})).toEqual({
        status: 'estimated',
        amountMicroUsd: 4500,
      });
    });

    it('is unknown, never silently free, when a count is not a whole number >= 0', () => {
      for (const count of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(estimateCallCost(withSearch, complete(1, 1), { webSearch: count })).toEqual({
          status: 'unknown',
          reason: 'usage-incomplete',
        });
      }
    });

    it('reports a missing price and incomplete usage before the units', () => {
      expect(estimateCallCost(undefined, complete(1, 1), { webSearch: 1 })).toEqual({
        status: 'unknown',
        reason: 'no-rate',
      });
      expect(estimateCallCost(price, { provenance: 'absent' }, { webSearch: 1 })).toEqual({
        status: 'unknown',
        reason: 'usage-incomplete',
      });
    });
  });
});

describe('foldCalls', () => {
  const when = { startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z' };
  const invoked = (
    callId: string,
    modelId: string,
    usage: TProviderCallObservation extends infer T
      ? T extends { usage: infer U }
        ? U
        : never
      : never,
    cost: TProviderCallCost,
  ): TProviderCallObservation => ({
    kind: 'call',
    callId,
    source: { kind: 'round', round: 1 },
    ...when,
    outcome: 'success',
    disposition: 'invoked',
    providerId: 'p',
    modelId,
    usage,
    cost,
  });
  const complete = (prompt: number, completion: number, cacheReadTokens?: number) =>
    ({
      provenance: 'complete',
      promptTokens: prompt,
      completionTokens: completion,
      totalTokens: prompt + completion,
      ...(cacheReadTokens !== undefined && { cacheReadTokens }),
    }) as const;

  it('sums tokens and costs of distinct calls, counting a call reported twice once', () => {
    const first = invoked('a', 'm1', complete(10, 2, 4), { status: 'billed', amountMicroUsd: 30 });
    const folded = foldCalls([
      first,
      first,
      invoked('b', 'm2', complete(5, 1), { status: 'estimated', amountMicroUsd: 12 }),
      {
        kind: 'call',
        callId: 'c',
        source: { kind: 'round', round: 2 },
        ...when,
        outcome: 'success',
        disposition: 'cache-hit',
      },
    ]);
    expect(folded).toEqual({
      calls: 2,
      usageUnknown: 0,
      promptTokens: 15,
      completionTokens: 3,
      totalTokens: 18,
      cacheReadTokens: 4,
      cost: { status: 'estimated', amountMicroUsd: 42 },
    });
  });

  it('leaves a call without complete usage or cost out of the sums and says so', () => {
    const folded = foldCalls([
      invoked('a', 'm1', complete(10, 2), { status: 'billed', amountMicroUsd: 30 }),
      invoked('b', 'm1', { provenance: 'absent' }, { status: 'unknown', reason: 'not-reported' }),
    ]);
    expect(folded).toMatchObject({
      calls: 2,
      usageUnknown: 1,
      totalTokens: 12,
      cost: { status: 'billed', amountMicroUsd: 30, unpriced: 1 },
    });
  });

  it('folds a managed request like a call', () => {
    const folded = foldCalls([
      {
        kind: 'managed-request',
        callId: 'e:f',
        frameId: 'f',
        providerId: 'p',
        modelId: 'm',
        usage: complete(8, 2),
        cost: { status: 'unknown', reason: 'not-reported' },
      },
    ]);
    expect(folded).toMatchObject({
      calls: 1,
      totalTokens: 10,
      cost: { status: 'unknown', unpriced: 1 },
    });
  });

  it('folds per model in first-seen order', () => {
    const byModel = foldCallsByModel([
      invoked('a', 'm1', complete(10, 2), { status: 'billed', amountMicroUsd: 30 }),
      invoked('b', 'm2', complete(5, 1), { status: 'billed', amountMicroUsd: 12 }),
      invoked('c', 'm1', complete(1, 1), { status: 'billed', amountMicroUsd: 3 }),
    ]);
    expect(byModel.map((share) => [share.modelId, share.totalTokens, share.cost])).toEqual([
      ['m1', 14, { status: 'billed', amountMicroUsd: 33 }],
      ['m2', 6, { status: 'billed', amountMicroUsd: 12 }],
    ]);
  });
});
