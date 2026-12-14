import { describe, expect, it } from 'vitest';

import { decodeProviderCallTrace, decodeUsageObservation } from '../usage-decode.js';

const snapshot = {
  kind: 'exact',
  scope: 'turn',
  totalTokens: 150,
  promptTokens: 100,
  completionTokens: 50,
  contextUsedTokens: 150,
  cost: { status: 'billed', amountMicroUsd: 42 },
};

describe('decodeUsageObservation', () => {
  it('reads a turn, a side call and a child run through one shape', () => {
    for (const source of [
      undefined,
      { scope: 'main', label: 'main thread' },
      { scope: 'side', id: 'session-title' },
      { scope: 'background', id: 'task-1', label: 'reviewer' },
    ]) {
      expect(
        decodeUsageObservation({
          usageObservationId: 'o1',
          outcome: 'success',
          ...(source && { source }),
          usage: snapshot,
        }),
      ).toMatchObject({
        usageObservationId: 'o1',
        usage: { totalTokens: 150 },
        ...(source && { source }),
      });
    }
  });

  it('does not require a turn id, and rejects one that is present and empty', () => {
    expect(decodeUsageObservation({ usageObservationId: 'o', outcome: 'success' })).toBeDefined();
    expect(
      decodeUsageObservation({ usageObservationId: 'o', outcome: 'success', turnId: '' }),
    ).toBeUndefined();
  });

  it('refuses a value in an older shape instead of reading it', () => {
    expect(decodeUsageObservation(snapshot)).toBeUndefined();
    expect(
      decodeUsageObservation({
        usageObservationId: 'o',
        outcome: 'success',
        source: { scope: 'tool', id: 'advisor' },
      }),
    ).toBeUndefined();
    expect(decodeUsageObservation(null)).toBeUndefined();
  });

  it('reads a malformed cost as one unpriced part and omits unreadable usage', () => {
    expect(
      decodeUsageObservation({
        usageObservationId: 'o',
        outcome: 'success',
        usage: { ...snapshot, cost: { status: 'billed', amountMicroUsd: -1 } },
      })?.usage?.cost,
    ).toEqual({ status: 'unknown', unpriced: 1 });
    const unreadable = decodeUsageObservation({
      usageObservationId: 'o',
      outcome: 'failure',
      usage: { ...snapshot, totalTokens: -1 },
    });
    expect(unreadable).toMatchObject({ usageObservationId: 'o', outcome: 'failure' });
    expect(unreadable?.usage).toBeUndefined();
  });
});

describe('decodeProviderCallTrace', () => {
  const entry = {
    traceId: '1234567890abcdef1234567890abcdef',
    parentSpanId: '1234567890abcdef',
    spanId: 'abcdef1234567890',
    startedAt: '2026-09-24T00:00:59.100Z',
    endedAt: '2026-09-24T00:00:59.900Z',
    outcome: 'success',
    round: 1,
    disposition: 'invoked',
  };

  it('reads the usage an invoked call stated with core’s reader and its cost', () => {
    const decoded = decodeProviderCallTrace({
      ...entry,
      usage: { provenance: 'complete', promptTokens: 4, completionTokens: 1, totalTokens: 5 },
      cost: { status: 'estimated', amountMicroUsd: 9 },
    });
    expect(decoded).toMatchObject({
      usage: { provenance: 'complete', totalTokens: 5 },
      cost: { status: 'estimated', amountMicroUsd: 9 },
    });
  });

  it('reads a claim that does not hold as partial usage, and refuses a malformed entry', () => {
    expect(
      decodeProviderCallTrace({
        ...entry,
        usage: { provenance: 'complete', promptTokens: 4, completionTokens: 1, totalTokens: 9 },
      })?.usage?.provenance,
    ).toBe('partial');
    expect(decodeProviderCallTrace({ ...entry, round: 0 })).toBeUndefined();
    expect(decodeProviderCallTrace({ ...entry, outcome: 'done' })).toBeUndefined();
  });
});
