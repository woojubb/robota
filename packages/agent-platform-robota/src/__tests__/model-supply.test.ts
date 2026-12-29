import type { TProviderCallObservation } from '@robota-sdk/agent-core';
import { describe, expect, it } from 'vitest';
import { callsUsage } from '../model-usage.js';

type TCall = Extract<TProviderCallObservation, { disposition: 'invoked' }>;

const call = (round: number, over: Partial<TCall> = {}): TCall => ({
  kind: 'call',
  source: { kind: 'round', round },
  disposition: 'invoked',
  callId: 'call-' + round,
  requestId: 'request-' + round,
  providerId: 'host',
  modelId: 'a',
  outcome: 'success',
  startedAt: '2026-12-29T00:00:01Z',
  endedAt: '2026-12-29T00:00:02Z',
  usage: {
    provenance: 'complete',
    promptTokens: 100000,
    completionTokens: 42,
    totalTokens: 100042,
    cacheReadTokens: 99400,
  },
  cost: { status: 'billed', amountMicroUsd: 450 },
  ...over,
});
const supply = { model: 'a', longThreshold: 100000, contextWindow: 1000000 };
const ceiling = { nextInputMax: 100100, nextOutputMax: 500 };
const usage = (...calls: TProviderCallObservation[]) =>
  callsUsage(calls, { ...supply, ceilings: calls.map(() => ceiling) });

describe('confirmed model operations', () => {
  it('prices each prompt including its cache at its own tier while preserving provider totals', () => {
    const small = call(1);
    const long = call(2, {
      usage: {
        provenance: 'complete',
        promptTokens: 100001,
        cacheReadTokens: 100000,
        completionTokens: 30,
        totalTokens: 100031,
      },
    });
    expect(usage(long, small)).toEqual({
      status: 'reported',
      units: 200073,
      detail: {
        modelCalls: 2,
        promptTokens: 200001,
        completionTokens: 72,
        chargeMicroUsd: 900,
        modelCall: 2,
        input: 600,
        output: 42,
        cacheRead: 99400,
        longInput: 1,
        longOutput: 30,
        longCacheRead: 100000,
      },
    });
  });

  it('excludes failed retries and internal summaries and deduplicates successful replays', () => {
    const first = call(1);
    const failed = call(1, { outcome: 'failure', callId: 'initial', requestId: 'failed' });
    const summary = call(2, { source: { kind: 'summary', round: 2 } });
    const replay = call(1, { callId: 'replay' });
    expect(usage(failed, first, first, summary, replay).detail).toMatchObject({
      modelCalls: 4,
      modelCall: 1,
      cacheRead: 99400,
    });
    expect(usage(failed, summary).detail).not.toHaveProperty('modelCall');
  });

  it('withholds conflicting, partial, estimated, mismatched, over-limit and undated cache write receipts', () => {
    const simple = {
      provenance: 'complete' as const,
      promptTokens: 50,
      completionTokens: 1,
      totalTokens: 51,
    };
    for (const calls of [
      [call(1), call(1, { usage: simple })],
      [call(1), call(1, { callId: 'retry', requestId: 'other' })],
      [call(1, { modelId: 'unknown' })],
      [call(1, { usage: { provenance: 'partial', promptTokens: 5 } })],
      [call(1, { usage: { ...simple, cacheWriteTokens: 50 } })],
      [call(1, { usage: { ...simple, cacheReadTokens: 51 } })],
      [call(1, { cost: { status: 'estimated', amountMicroUsd: 5 } })],
      [call(1, { usage: { ...simple, promptTokens: 100101, totalTokens: 100102 } })],
      [call(1, { usage: { ...simple, completionTokens: 501, totalTokens: 551 } })],
    ]) {
      const { detail } = usage(...calls);
      expect(detail.unverifiedCalls).toBe(1);
      expect(detail).not.toHaveProperty('modelCall');
      expect(detail).not.toHaveProperty('input');
    }
  });
});

it('reuses a single authorization for a redelivered observation, even when it was observed only once at dispatch', () => {
  const original = call(1);
  const next = call(2, {
    usage: { provenance: 'complete', promptTokens: 10, completionTokens: 2, totalTokens: 12 },
  });
  const result = callsUsage([original, structuredClone(original), next], {
    ...supply,
    ceilings: [ceiling, { nextInputMax: 20, nextOutputMax: 4 }],
  });
  expect(result.detail).toMatchObject({ modelCalls: 2, modelCall: 2, input: 610, output: 44 });
  expect(result.detail).not.toHaveProperty('unverifiedCalls');
});
