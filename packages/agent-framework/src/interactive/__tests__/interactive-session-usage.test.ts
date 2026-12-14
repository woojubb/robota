import { buildProviderCallObservation } from '@robota-sdk/agent-core';
import { describe, expect, it } from 'vitest';

import {
  buildResult,
  createUsageSummaryEntry,
  createSourceUsageSummaryEntry,
  createUsageObservationEntry,
} from '../interactive-session-execution.js';
import { attributeTurnModels } from '../interactive-session-usage-observation.js';

import type {
  IContextWindowState,
  TProviderCallCost,
  TProviderCallObservation,
  TProviderCallUsage,
} from '@robota-sdk/agent-core';

const CONTEXT_STATE: IContextWindowState = {
  maxTokens: 1000,
  usedTokens: 150,
  usedPercentage: 15,
  remainingPercentage: 85,
};

const STAMP = Date.parse('2026-01-01T00:00:00.000Z');

/** One settled call as core observes it: the usage and cost are exactly what the adapter stated. */
function observed(
  callId: string,
  modelId: string,
  usage: TProviderCallUsage | undefined,
  options: {
    round?: number;
    outcome?: 'success' | 'failure' | 'interrupted';
    cost?: TProviderCallCost;
  } = {},
): TProviderCallObservation {
  return buildProviderCallObservation({
    callId,
    source: { kind: 'round', round: options.round ?? 1 },
    startedAtMs: STAMP,
    endedAtMs: STAMP + 1,
    outcome: options.outcome ?? 'success',
    disposition: 'invoked',
    providerId: 'vendor',
    modelId,
    ...(usage !== undefined && { usage }),
    ...(options.cost !== undefined && { cost: options.cost }),
  });
}

const complete = (
  promptTokens: number,
  completionTokens: number,
  extra: object = {},
): TProviderCallUsage => ({
  provenance: 'complete',
  promptTokens,
  completionTokens,
  totalTokens: promptTokens + completionTokens,
  ...extra,
});

const estimated = (amountMicroUsd: number): TProviderCallCost => ({
  status: 'estimated',
  amountMicroUsd,
});

describe('interactive session usage summaries', () => {
  it('folds the turn usage from its provider calls and leaves a cost the call did not state unknown', () => {
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, undefined, [
      observed('call-1', 'no-such-model-xyz', complete(100, 50)),
    ]);

    expect(result.usage).toEqual({
      kind: 'exact',
      scope: 'turn',
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      contextUsedTokens: 150,
      contextMaxTokens: 1000,
      contextUsedPercentage: 15,
      cost: { status: 'unknown', unpriced: 1 },
    });
  });

  it('takes the cost an actual provider call stated and keeps its estimated label', () => {
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'main-model', [
      observed('call-1', 'main-model', complete(100, 50), { cost: estimated(750) }),
    ]);

    expect(result.usage?.cost).toEqual({ status: 'estimated', amountMicroUsd: 750 });
  });

  it('sums distinct rounds in one turn and folds the cost each call stated', () => {
    const calls = [
      observed('call-1', 'main-model', complete(100, 50), { round: 1, cost: estimated(750) }),
      observed('call-2', 'small-model', complete(200, 100), { round: 2, cost: estimated(90) }),
    ];
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'main-model', calls);
    expect(result.usage).toMatchObject({
      promptTokens: 300,
      completionTokens: 150,
      totalTokens: 450,
      cost: { status: 'estimated', amountMicroUsd: 840 },
    });
  });

  it('records a turn whose priced calls were all billed as billed', () => {
    const calls = [
      observed('call-1', 'main-model', complete(100, 50), {
        round: 1,
        cost: { status: 'billed', amountMicroUsd: 700 },
      }),
      observed('call-2', 'main-model', complete(100, 50), {
        round: 2,
        cost: { status: 'billed', amountMicroUsd: 300 },
      }),
    ];
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'main-model', calls);
    expect(result.usage?.cost).toEqual({ status: 'billed', amountMicroUsd: 1_000 });
  });

  it('is estimated when any priced call was estimated beside a billed one', () => {
    const calls = [
      observed('call-1', 'main-model', complete(100, 50), {
        round: 1,
        cost: { status: 'billed', amountMicroUsd: 700 },
      }),
      observed('call-2', 'main-model', complete(100, 50), { round: 2, cost: estimated(300) }),
    ];
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'main-model', calls);
    expect(result.usage?.cost).toEqual({ status: 'estimated', amountMicroUsd: 1_000 });
  });

  it('sums eleven priced calls and counts the one that is unpriced', () => {
    const priced = Array.from({ length: 11 }, (_, index) =>
      observed(`call-${index}`, 'main-model', complete(10, 5), {
        round: index + 1,
        cost: estimated(100),
      }),
    );
    const unpriced = observed('call-11', 'main-model', complete(10, 5), {
      round: 12,
      cost: { status: 'unknown', reason: 'no-rate' },
    });
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'main-model', [
      ...priced,
      unpriced,
    ]);
    expect(result.usage?.cost).toEqual({ status: 'estimated', amountMicroUsd: 1_100, unpriced: 1 });
  });

  it('states the sum of the priced calls beside the count of a call whose cost is unknown', () => {
    const calls = [
      observed('call-1', 'main-model', complete(100, 50), { round: 1, cost: estimated(750) }),
      observed('call-2', 'no-such-model-xyz', complete(200, 100), {
        round: 2,
        cost: { status: 'unknown', reason: 'no-rate' },
      }),
    ];
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'main-model', calls);
    expect(result.usage).toMatchObject({
      kind: 'exact',
      totalTokens: 450,
      cost: { status: 'estimated', amountMicroUsd: 750, unpriced: 1 },
    });
  });

  it('keeps a failed call that reported nothing from stating a cost, and from counting its tokens', () => {
    const calls = [
      observed('call-1', 'main-model', complete(100, 50), { round: 1, cost: estimated(750) }),
      observed('call-2', 'main-model', undefined, { round: 2, outcome: 'failure' }),
    ];
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'main-model', calls);
    expect(result.usage).toMatchObject({
      kind: 'estimated',
      totalTokens: 150,
      cost: { status: 'estimated', amountMicroUsd: 750, unpriced: 1 },
    });
  });

  it('takes the stated cost of a cached call and leaves an unstated one unknown', () => {
    const cached = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'cached-model', [
      observed('call-1', 'cached-model', complete(1_000, 100, { cacheReadTokens: 800, cacheWriteTokens: 100 }), {
        cost: estimated(1_610),
      }),
    ]);
    expect(cached.usage?.cost).toEqual({ status: 'estimated', amountMicroUsd: 1_610 });
    const inconsistent = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'cached-model', [
      observed('call-1', 'cached-model', complete(1_000, 100, { cacheReadTokens: 800, cacheWriteTokens: 300 })),
    ]);
    expect(inconsistent.usage).toMatchObject({
      kind: 'exact',
      totalTokens: 1_100,
      cost: { status: 'unknown', unpriced: 1 },
    });
  });

  it('keeps verified gateway snapshot usage exact while leaving an unstated cost unknown', () => {
    const model = 'deepseek/deepseek-v4.1-flash-1017';
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, model, [
      observed('call-1', model, complete(1_591, 117), {
        cost: { status: 'unknown', reason: 'no-rate' },
      }),
    ]);
    expect(result.usage).toMatchObject({
      kind: 'exact', promptTokens: 1_591, completionTokens: 117,
      totalTokens: 1_708, cost: { status: 'unknown', unpriced: 1 },
    });
  });

  it('reports no usage for a turn without a provider call', () => {
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'no-such-model-xyz');

    expect(result.usage).toBeUndefined();
  });

  // The source-attribution entry derives no cost: it is one unpriced part.
  it('source-attributed usage carries an unknown cost counted as one unpriced part', () => {
    const entry = createSourceUsageSummaryEntry(
      { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
      { scope: 'subagent', id: 'agent_1' },
    );
    expect(entry.data?.cost).toEqual({ status: 'unknown', unpriced: 1 });
    expect(entry.data).not.toHaveProperty('contextMaxTokens');
    expect(entry.data).not.toHaveProperty('contextUsedPercentage');
  });

  it('states the context share only when the session had a known window', () => {
    const result = buildResult(
      'done',
      [],
      [],
      0,
      { usedTokens: 150 },
      undefined,
      undefined,
      [observed('call-1', 'no-such-model-xyz', complete(100, 50))],
    );

    expect(result.usage).toMatchObject({ contextUsedTokens: 150 });
    expect(result.usage).not.toHaveProperty('contextMaxTokens');
    expect(result.usage).not.toHaveProperty('contextUsedPercentage');
  });

  it('creates persisted usage-summary history entries', () => {
    const usage = {
      kind: 'exact' as const,
      scope: 'turn' as const,
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      contextUsedTokens: 150,
      contextMaxTokens: 1000,
      contextUsedPercentage: 15,
      cost: { status: 'unknown' as const, unpriced: 1 },
    };

    const entry = createUsageSummaryEntry(usage);

    expect(entry.category).toBe('event');
    expect(entry.type).toBe('usage-summary');
    expect(entry.data).toEqual(usage);
  });

  it('persists a content-free observation even when a started turn has zero usage', () => {
    const entry = createUsageObservationEntry({
      turnId: 'turn-1',
      outcome: 'failure',
      providerId: 'anthropic',
      modelId: 'gpt-5.6-sol',
      driverId: 'app',
    });

    expect(entry).toMatchObject({
      category: 'event',
      type: 'usage-observation',
      data: {
        usageObservationId: 'turn-1',
        turnId: 'turn-1',
        outcome: 'failure',
        providerId: 'anthropic',
        modelId: 'gpt-5.6-sol',
        surface: 'desktop-app',
      },
    });
    expect(entry.data?.usage).toBeUndefined();
  });

  it('uses trusted surface metadata independently from an opaque driver id', () => {
    const entry = createUsageObservationEntry({
      turnId: 'turn-remote',
      outcome: 'success',
      driverId: 'device-sha256',
      surface: 'remote',
    });

    expect(entry.data).toMatchObject({ surface: 'remote' });
  });

  it('counts a call reported twice once, keyed by its call ID', () => {
    const call = observed('call-1', 'gpt-test', complete(10, 5));
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'gpt-test', [call, call]);

    expect(result.usage).toMatchObject({ promptTokens: 10, completionTokens: 5, totalTokens: 15 });
  });
});

describe('attributeTurnModels pricing', () => {
  it('attributes each call of a multi-model turn the cost it stated', () => {
    const { modelShares } = attributeTurnModels([
      observed('call-1', 'cached-model', complete(1_000, 100, { cacheReadTokens: 900 }), {
        cost: estimated(1_380),
      }),
      observed('call-2', 'plain-model', complete(1_000, 100), { cost: estimated(3_000) }),
    ]);
    const cached = modelShares?.find((share) => share.modelId === 'cached-model');
    expect(cached?.cost).toEqual({ status: 'estimated', amountMicroUsd: 1_380 });
  });

  it.each([
    {
      stated: { status: 'billed', amountMicroUsd: 0 } as TProviderCallCost,
      cost: { status: 'billed', amountMicroUsd: 0 },
    },
    {
      stated: { status: 'billed', amountMicroUsd: 250_000 } as TProviderCallCost,
      cost: { status: 'billed', amountMicroUsd: 250_000 },
    },
    {
      stated: { status: 'unknown', reason: 'charge-unavailable' } as TProviderCallCost,
      cost: { status: 'unknown', unpriced: 1 },
    },
  ])('attributes the stated cost $stated to the model', ({ stated, cost }) => {
    const { modelShares } = attributeTurnModels([
      observed('call-1', 'main-model', complete(20, 10), { cost: stated }),
      observed('call-2', 'plain-model', complete(20, 10), { cost: estimated(100) }),
    ]);
    const share = modelShares?.find(({ modelId }) => modelId === 'main-model');
    expect(share?.cost).toEqual(cost);
  });

  it('sums the cost each call of one model stated for itself', () => {
    const { modelShares } = attributeTurnModels([
      observed('call-1', 'tiered-model', complete(60_000, 1_000), { cost: estimated(6_500) }),
      observed('call-2', 'tiered-model', complete(60_000, 1_000), { cost: estimated(6_500) }),
      observed('call-3', 'plain-model', complete(60_000, 1_000), { cost: estimated(1_000) }),
    ]);

    const tiered = modelShares?.find((share) => share.modelId === 'tiered-model');
    expect(tiered?.promptTokens).toBe(120_000);
    expect(tiered?.cost).toEqual({ status: 'estimated', amountMicroUsd: 13_000 });
  });

  it('names the one model that answered, and ignores a call that failed', () => {
    expect(
      attributeTurnModels([
        observed('call-1', 'main-model', undefined, { outcome: 'failure' }),
        observed('call-2', 'small-model', complete(1, 1)),
      ]),
    ).toEqual({ answeredBy: { providerId: 'vendor', modelId: 'small-model' } });
  });
});
