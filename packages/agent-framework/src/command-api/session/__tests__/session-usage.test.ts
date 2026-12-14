import { describe, expect, it } from 'vitest';

import { readSessionUsageRecords } from '../session-usage.js';

import type { IHistoryEntry } from '@robota-sdk/agent-core';

function usageEntry(data: Record<string, unknown>): IHistoryEntry {
  return {
    id: 'entry',
    timestamp: new Date(0),
    category: 'event',
    type: 'usage-summary',
    data,
  } as IHistoryEntry;
}

describe('readSessionUsageRecords', () => {
  it('keeps a stored cost with its status and amount', () => {
    expect(
      readSessionUsageRecords([
        usageEntry({
          promptTokens: 10,
          completionTokens: 2,
          cost: { status: 'estimated', amountMicroUsd: 500_000 },
        }),
        usageEntry({
          promptTokens: 1,
          completionTokens: 1,
          cost: { status: 'billed', amountMicroUsd: 0, unpriced: 2 },
        }),
      ]),
    ).toEqual([
      {
        promptTokens: 10,
        completionTokens: 2,
        cost: { status: 'estimated', amountMicroUsd: 500_000 },
      },
      {
        promptTokens: 1,
        completionTokens: 1,
        cost: { status: 'billed', amountMicroUsd: 0, unpriced: 2 },
      },
    ]);
  });

  it.each([
    { status: 'estimated', amountMicroUsd: -250_000 },
    { status: 'estimated', amountMicroUsd: Number.NaN },
    { status: 'estimated', amountMicroUsd: 0.5 },
    { status: 'estimated', amountMicroUsd: Number.POSITIVE_INFINITY },
    { status: 'exact', amountMicroUsd: 1 },
    undefined,
  ])('reads a stored cost of %j as one unpriced part', (cost) => {
    const records = readSessionUsageRecords([
      usageEntry({
        promptTokens: 10,
        completionTokens: 2,
        cost: { status: 'estimated', amountMicroUsd: 1 },
      }),
      usageEntry({ promptTokens: 10, completionTokens: 2, cost }),
    ]);
    expect(records[1]).toEqual({
      promptTokens: 10,
      completionTokens: 2,
      cost: { status: 'unknown', unpriced: 1 },
    });
  });
});
