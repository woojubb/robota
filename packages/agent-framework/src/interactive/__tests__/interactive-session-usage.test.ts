import {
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

import type { IContextWindowState, TUniversalMessage } from '@robota-sdk/agent-core';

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

describe('interactive session usage summaries', () => {
  it('extracts exact provider usage from completed assistant messages', () => {
    const sessionHistory: TUniversalMessage[] = [
      {
        id: 'user_1',
        role: 'user',
        content: 'hello',
        state: 'complete',
        timestamp: new Date(),
      },
      {
        id: 'assistant_1',
        role: 'assistant',
        content: 'done',
        state: 'complete',
        timestamp: new Date(),
        metadata: { inputTokens: 100, outputTokens: 50 },
      },
    ];

    const result = buildResult('done', sessionHistory, [], 0, CONTEXT_STATE);

    expect(result.usage).toEqual({
      kind: 'estimated',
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

  it('prices only complete, actual provider calls and labels table-derived cost estimated', () => {
    const sessionHistory: TUniversalMessage[] = [
      { id: 'u1', role: 'user', content: 'hi', state: 'complete', timestamp: new Date() },
      {
        id: 'a1',
        role: 'assistant',
        content: 'done',
        state: 'complete',
        timestamp: new Date(),
        metadata: { inputTokens: 100, outputTokens: 50 },
      },
    ];

    // main-model = $2.5/M input, $10/M output → (100/1e6)*2.5 + (50/1e6)*10 = 0.00075.
    const result = buildResult('done', sessionHistory, [], 0, CONTEXT_STATE, undefined, 'main-model', [{
      callId: '123e4567-e89b-42d3-a456-426614174000',
      round: 1,
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      outcome: 'success',
      disposition: 'invoked',
      modelId: 'main-model',
      usageProvenance: 'complete',
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
    }]);

    expect(result.usage?.costStatus).toBe('estimated');
    expect(result.usage?.costUsd).toBeCloseTo(0.00075, 10);
  });

  it('sums distinct rounds in one turn and prices each verified model separately', () => {
    const stamp = new Date().toISOString();
    const sessionHistory: TUniversalMessage[] = [
      { id: 'a1', role: 'assistant', content: 'first', state: 'complete', timestamp: new Date(), metadata: { usageObservationId: 'turn-1', round: 1, inputTokens: 100, outputTokens: 50 } },
      { id: 'a2', role: 'assistant', content: 'second', state: 'complete', timestamp: new Date(), metadata: { usageObservationId: 'turn-1', round: 2, inputTokens: 200, outputTokens: 100 } },
    ];
    const calls = [
      { callId: '123e4567-e89b-42d3-a456-426614174000', round: 1, startedAt: stamp, endedAt: stamp, outcome: 'success' as const, disposition: 'invoked' as const, modelId: 'main-model', usageProvenance: 'complete' as const, promptTokens: 100, completionTokens: 50, totalTokens: 150 },
      { callId: '223e4567-e89b-42d3-a456-426614174000', round: 2, startedAt: stamp, endedAt: stamp, outcome: 'success' as const, disposition: 'invoked' as const, modelId: 'small-model', usageProvenance: 'complete' as const, promptTokens: 200, completionTokens: 100, totalTokens: 300 },
    ];
    const result = buildResult('done', sessionHistory, [], 0, CONTEXT_STATE, undefined, 'main-model', calls);
    expect(result.usage).toMatchObject({ promptTokens: 300, completionTokens: 150, totalTokens: 450, costStatus: 'estimated' });
    expect(result.usage?.costUsd).toBeCloseTo(0.00084, 8);
    expect(buildResult('done', sessionHistory, [], 0, CONTEXT_STATE, undefined, 'main-model', [calls[0]!]).usage?.costStatus).toBe('unknown');
  });

  it('prices a cached call at the cache rates and leaves an inconsistent one unpriced', () => {
    const stamp = new Date().toISOString();
    const history: TUniversalMessage[] = [
      { id: 'a1', role: 'assistant', content: 'x', state: 'complete', timestamp: new Date(), metadata: { usageObservationId: 'turn-1', round: 1, inputTokens: 1_000, outputTokens: 100 } },
    ];
    const call = (cache: { cacheReadTokens?: number; cacheWriteTokens?: number }) => ({
      callId: '123e4567-e89b-42d3-a456-426614174000', round: 1, startedAt: stamp, endedAt: stamp,
      outcome: 'success' as const, disposition: 'invoked' as const, modelId: 'cached-model',
      usageProvenance: 'complete' as const, promptTokens: 1_000, completionTokens: 100, totalTokens: 1_100,
      ...cache,
    });
    const cached = buildResult('done', history, [], 0, CONTEXT_STATE, undefined, 'cached-model', [
      call({ cacheReadTokens: 800, cacheWriteTokens: 100 }),
    ]);
    expect(cached.usage?.costUsd).toBeCloseTo((100 * 2 + 800 * 0.2 + 100 * 2.5 + 100 * 10) / 1_000_000, 10);
    const inconsistent = buildResult('done', history, [], 0, CONTEXT_STATE, undefined, 'cached-model', [
      call({ cacheReadTokens: 800, cacheWriteTokens: 300 }),
    ]);
    expect(inconsistent.usage?.costStatus).toBe('unknown');
  });

  it('does not persist a non-finite estimate from an unrecognized model key', () => {
    const stamp = new Date().toISOString();
    const result = buildResult('done', [{
      id: 'a1', role: 'assistant', content: 'done', state: 'complete', timestamp: new Date(),
      metadata: { inputTokens: 1, outputTokens: 1 },
    }], [], 0, CONTEXT_STATE, undefined, 'constructor', [{
      callId: '123e4567-e89b-42d3-a456-426614174000', round: 1,
      startedAt: stamp, endedAt: stamp, outcome: 'success', disposition: 'invoked',
      modelId: 'constructor', usageProvenance: 'complete', promptTokens: 1, completionTokens: 1, totalTokens: 2,
    }]);
    expect(result.usage?.costStatus).toBe('unknown');
    expect(result.usage?.costUsd).toBeUndefined();
  });

  it('keeps verified gateway snapshot usage exact while leaving an unregistered cost unknown', () => {
    const model = 'deepseek/deepseek-v4.1-flash-1017';
    const stamp = new Date().toISOString();
    const result = buildResult('done', [{
      id: 'assistant', role: 'assistant', content: 'done', state: 'complete', timestamp: new Date(),
      metadata: { inputTokens: 1_591, outputTokens: 117 },
    }], [], 0, CONTEXT_STATE, undefined, model, [{
      callId: '123e4567-e89b-42d3-a456-426614174000', round: 1,
      startedAt: stamp, endedAt: stamp, outcome: 'success', disposition: 'invoked',
      modelId: model, usageProvenance: 'complete', promptTokens: 1_591,
      completionTokens: 117, totalTokens: 1_708,
    }]);
    expect(result.usage).toMatchObject({
      kind: 'exact', promptTokens: 1_591, completionTokens: 117,
      totalTokens: 1_708, costStatus: 'unknown',
    });
    expect(result.usage).not.toHaveProperty('costUsd');
  });

  it('leaves costUsd absent + costStatus unknown for an unpriced model', () => {
    const sessionHistory: TUniversalMessage[] = [
      { id: 'u1', role: 'user', content: 'hi', state: 'complete', timestamp: new Date() },
      {
        id: 'a1',
        role: 'assistant',
        content: 'done',
        state: 'complete',
        timestamp: new Date(),
        metadata: { inputTokens: 100, outputTokens: 50 },
      },
    ];

    const result = buildResult(
      'done',
      sessionHistory,
      [],
      0,
      CONTEXT_STATE,
      undefined,
      'no-such-model-xyz',
    );

    expect(result.usage?.costStatus).toBe('unknown');
    expect(result.usage?.costUsd).toBeUndefined();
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

  it('deduplicates repeated persisted usage fragments by provider-round identity', () => {
    const duplicate = {
      role: 'assistant' as const,
      content: 'done',
      id: 'a1',
      timestamp: new Date(),
      state: 'complete' as const,
      metadata: {
        usageObservationId: 'provider-round-1',
        inputTokens: 10,
        outputTokens: 5,
      },
    };
    const result = buildResult(
      'done',
      [duplicate, { ...duplicate, id: 'a1-replayed' }],
      [],
      0,
      { usedTokens: 15, maxTokens: 1000, usedPercentage: 1.5, remainingPercentage: 98.5 },
      undefined,
      'gpt-test',
    );

    expect(result.usage).toMatchObject({
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
    });
  });
});

describe('attributeTurnModels pricing', () => {
  it('prices each call of a multi-model turn at its cache rates', () => {
    const call = (modelId: string, cacheReadTokens?: number) => ({
      outcome: 'success',
      disposition: 'invoked',
      providerId: 'vendor',
      modelId,
      usageProvenance: 'complete',
      promptTokens: 1_000,
      completionTokens: 100,
      ...(cacheReadTokens !== undefined && { cacheReadTokens }),
    });
    const { modelShares } = attributeTurnModels([call('cached-model', 900), call('plain-model')]);
    const cached = modelShares?.find((share) => share.modelId === 'cached-model');
    expect(cached?.costUsd).toBeCloseTo((100 * 2 + 900 * 0.2 + 100 * 10) / 1_000_000, 10);
  });

  it.each([0, 0.25, null])('uses the billed amount (%s) ahead of an available list price', (billedCostUsd) => {
    const call = {
      outcome: 'success',
      disposition: 'invoked',
      providerId: 'gateway',
      usageProvenance: 'complete',
      promptTokens: 20,
      completionTokens: 10,
    };
    const { modelShares } = attributeTurnModels([
      { ...call, modelId: 'main-model', billedCostUsd, estimatedCostUsd: 0.5 },
      { ...call, modelId: 'plain-model' },
    ]);
    const share = modelShares?.find(({ modelId }) => modelId === 'main-model');
    expect(share?.costUsd).toBe(billedCostUsd ?? undefined);
    expect(share?.costStatus).toBe(billedCostUsd === null ? 'unknown' : 'estimated');
  });

  it('prices each call on its own so a tiered model is not charged the long-prompt rate for a summed total', () => {
    const call = (modelId: string) => ({
      outcome: 'success',
      disposition: 'invoked',
      providerId: 'anthropic',
      modelId,
      usageProvenance: 'complete',
      promptTokens: 60_000,
      completionTokens: 1_000,
    });

    const { modelShares } = attributeTurnModels([
      call('tiered-model'),
      call('tiered-model'),
      call('plain-model'),
    ]);

    const haiku = modelShares?.find((share) => share.modelId === 'tiered-model');
    const perCall = calculateModelCost('tiered-model', 60_000, 1_000) as number;
    expect(haiku?.promptTokens).toBe(120_000);
    expect(haiku?.costUsd).toBeCloseTo(perCall * 2, 10);
    expect(haiku?.costUsd).toBeLessThan(calculateModelCost('tiered-model', 120_000, 2_000)!);
  });
});
