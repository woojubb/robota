import {
  buildProviderCallObservation,
  calculateModelCost,
  clearRegisteredModelPrices,
  registerModelPrices,
} from '@robota-sdk/agent-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  buildResult,
  createUsageSummaryEntry,
  createSourceUsageSummaryEntry,
  createUsageObservationEntry,
} from '../interactive-session-execution.js';
import { attributeTurnModels } from '../interactive-session-usage-observation.js';

import type { IContextWindowState, TProviderCallObservation } from '@robota-sdk/agent-core';

const CONTEXT_STATE: IContextWindowState = {
  maxTokens: 1000,
  usedTokens: 150,
  usedPercentage: 15,
  remainingPercentage: 85,
};

beforeEach(() => {
  registerModelPrices(
    { id: 'main-model', inputPerMillion: 2.5, outputPerMillion: 10 },
    { id: 'small-model', inputPerMillion: 0.15, outputPerMillion: 0.6 },
    { id: 'plain-model', inputPerMillion: 2, outputPerMillion: 10 },
    {
      id: 'cached-model',
      inputPerMillion: 2,
      outputPerMillion: 10,
      cacheReadPerMillion: 0.2,
      cacheWritePerMillion: 2.5,
    },
    {
      id: 'tiered-model',
      inputPerMillion: 0.1,
      outputPerMillion: 0.5,
      longPrompt: { aboveInputTokens: 100_000, inputPerMillion: 0.5, outputPerMillion: 2.5 },
    },
  );
});
afterEach(() => clearRegisteredModelPrices());

const STAMP = Date.parse('2026-01-01T00:00:00.000Z');

/** One settled call as core observes it: the builder prices it from what the adapter attested. */
function observed(
  callId: string,
  modelId: string,
  usage: Record<string, unknown> | undefined,
  options: { round?: number; outcome?: 'success' | 'failure' | 'interrupted' } = {},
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
    ...(usage !== undefined && { settlement: { usage: usage as never } }),
  });
}

const complete = (promptTokens: number, completionTokens: number, extra: object = {}) => ({
  provenance: 'complete',
  promptTokens,
  completionTokens,
  totalTokens: promptTokens + completionTokens,
  ...extra,
});

describe('interactive session usage summaries', () => {
  it('folds the turn usage from its provider calls and leaves an unregistered price unknown', () => {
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
      costStatus: 'unknown',
    });
  });

  it('prices only actual provider calls and labels table-derived cost estimated', () => {
    // main-model = $2.5/M input, $10/M output → (100/1e6)*2.5 + (50/1e6)*10 = 0.00075.
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'main-model', [
      observed('call-1', 'main-model', complete(100, 50)),
    ]);

    expect(result.usage?.costStatus).toBe('estimated');
    expect(result.usage?.costUsd).toBeCloseTo(0.00075, 10);
  });

  it('sums distinct rounds in one turn and prices each model separately', () => {
    const calls = [
      observed('call-1', 'main-model', complete(100, 50), { round: 1 }),
      observed('call-2', 'small-model', complete(200, 100), { round: 2 }),
    ];
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'main-model', calls);
    expect(result.usage).toMatchObject({ promptTokens: 300, completionTokens: 150, totalTokens: 450, costStatus: 'estimated' });
    expect(result.usage?.costUsd).toBeCloseTo(0.00084, 8);
  });

  it('states no cost for a turn that has a call it could not price', () => {
    const calls = [
      observed('call-1', 'main-model', complete(100, 50), { round: 1 }),
      observed('call-2', 'no-such-model-xyz', complete(200, 100), { round: 2 }),
    ];
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'main-model', calls);
    expect(result.usage).toMatchObject({ kind: 'exact', totalTokens: 450, costStatus: 'unknown' });
    expect(result.usage).not.toHaveProperty('costUsd');
  });

  it('keeps a failed call that reported nothing from stating a cost, and from counting its tokens', () => {
    const calls = [
      observed('call-1', 'main-model', complete(100, 50), { round: 1 }),
      observed('call-2', 'main-model', undefined, { round: 2, outcome: 'failure' }),
    ];
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'main-model', calls);
    expect(result.usage).toMatchObject({ kind: 'estimated', totalTokens: 150, costStatus: 'unknown' });
  });

  it('prices a cached call at the cache rates and leaves an inconsistent one without usage', () => {
    const cached = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'cached-model', [
      observed('call-1', 'cached-model', complete(1_000, 100, { cacheReadTokens: 800, cacheWriteTokens: 100 })),
    ]);
    expect(cached.usage?.costUsd).toBeCloseTo((100 * 2 + 800 * 0.2 + 100 * 2.5 + 100 * 10) / 1_000_000, 10);
    const inconsistent = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'cached-model', [
      observed('call-1', 'cached-model', complete(1_000, 100, { cacheReadTokens: 800, cacheWriteTokens: 300 })),
    ]);
    expect(inconsistent.usage).toBeUndefined();
  });

  it('does not state a cost for a model key that is only an inherited property name', () => {
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'constructor', [
      observed('call-1', 'constructor', complete(1, 1)),
    ]);
    expect(result.usage?.costStatus).toBe('unknown');
    expect(result.usage?.costUsd).toBeUndefined();
  });

  it('keeps verified gateway snapshot usage exact while leaving an unregistered cost unknown', () => {
    const model = 'deepseek/deepseek-v4.1-flash-1017';
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, model, [
      observed('call-1', model, complete(1_591, 117)),
    ]);
    expect(result.usage).toMatchObject({
      kind: 'exact', promptTokens: 1_591, completionTokens: 117,
      totalTokens: 1_708, costStatus: 'unknown',
    });
    expect(result.usage).not.toHaveProperty('costUsd');
  });

  it('reports no usage for a turn without a provider call', () => {
    const result = buildResult('done', [], [], 0, CONTEXT_STATE, undefined, 'no-such-model-xyz');

    expect(result.usage).toBeUndefined();
  });

  // The source-attribution entry derives no cost → costStatus 'unknown' + no costUsd,
  // honoring the invariant "costUsd present iff costStatus !== 'unknown'".
  it('source-attributed usage carries costStatus unknown and no costUsd', () => {
    const entry = createSourceUsageSummaryEntry(
      { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
      { scope: 'subagent', id: 'agent_1' },
    );
    expect(entry.data?.costStatus).toBe('unknown');
    expect(entry.data?.costUsd).toBeUndefined();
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
      costStatus: 'unknown' as const,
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
  it('prices each call of a multi-model turn at its cache rates', () => {
    const { modelShares } = attributeTurnModels([
      observed('call-1', 'cached-model', complete(1_000, 100, { cacheReadTokens: 900 })),
      observed('call-2', 'plain-model', complete(1_000, 100)),
    ]);
    const cached = modelShares?.find((share) => share.modelId === 'cached-model');
    expect(cached?.costUsd).toBeCloseTo((100 * 2 + 900 * 0.2 + 100 * 10) / 1_000_000, 10);
  });

  it.each([0, 0.25, null])('uses the billed amount (%s) ahead of an available list price', (billedCostUsd) => {
    const { modelShares } = attributeTurnModels([
      observed('call-1', 'main-model', complete(20, 10, { billedCostUsd, estimatedCostUsd: 0.5 })),
      observed('call-2', 'plain-model', complete(20, 10)),
    ]);
    const share = modelShares?.find(({ modelId }) => modelId === 'main-model');
    expect(share?.costUsd).toBe(billedCostUsd ?? undefined);
    expect(share?.costStatus).toBe(billedCostUsd === null ? 'unknown' : 'estimated');
  });

  it('prices each call on its own so a tiered model is not charged the long-prompt rate for a summed total', () => {
    const { modelShares } = attributeTurnModels([
      observed('call-1', 'tiered-model', complete(60_000, 1_000)),
      observed('call-2', 'tiered-model', complete(60_000, 1_000)),
      observed('call-3', 'plain-model', complete(60_000, 1_000)),
    ]);

    const haiku = modelShares?.find((share) => share.modelId === 'tiered-model');
    const perCall = calculateModelCost('tiered-model', 60_000, 1_000) as number;
    expect(haiku?.promptTokens).toBe(120_000);
    expect(haiku?.costUsd).toBeCloseTo(perCall * 2, 10);
    expect(haiku?.costUsd).toBeLessThan(calculateModelCost('tiered-model', 120_000, 2_000)!);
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
