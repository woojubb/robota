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
  it('keeps a stored cost that is a number >= 0', () => {
    expect(
      readSessionUsageRecords([
        usageEntry({
          promptTokens: 10,
          completionTokens: 2,
          costUsd: 0.5,
          costStatus: 'estimated',
        }),
        usageEntry({ promptTokens: 1, completionTokens: 1, costUsd: 0, costStatus: 'exact' }),
      ]),
    ).toEqual([
      { promptTokens: 10, completionTokens: 2, costUsd: 0.5, costStatus: 'estimated' },
      { promptTokens: 1, completionTokens: 1, costUsd: 0, costStatus: 'exact' },
    ]);
  });

  it.each([-0.25, Number.NaN, Number.POSITIVE_INFINITY])(
    'does not sum a stored cost of %s and marks the record unknown',
    (costUsd) => {
      const records = readSessionUsageRecords([
        usageEntry({ promptTokens: 10, completionTokens: 2, costUsd: 1, costStatus: 'estimated' }),
        usageEntry({ promptTokens: 10, completionTokens: 2, costUsd, costStatus: 'estimated' }),
      ]);
      expect(records[1]).toEqual({ promptTokens: 10, completionTokens: 2, costStatus: 'unknown' });
      expect(records.reduce((sum, record) => sum + (record.costUsd ?? 0), 0)).toBe(1);
    },
  );
});
