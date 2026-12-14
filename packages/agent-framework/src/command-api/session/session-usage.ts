/**
 * The session's recorded token usage, one record per usage entry, read from the history the session
 * persists: every turn's usage and every other model it consulted (the advisor) land there, so a
 * reader that totals these records totals everything the session spent.
 */

import { readCostTotal } from '@robota-sdk/agent-core';

import type { IHistoryEntry } from '@robota-sdk/agent-core';
import type { IUsageSource, TUsageCost } from '@robota-sdk/agent-interface/analytics';

export interface ISessionUsageRecord {
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** What the usage cost; unknown when the record carries no valid cost. */
  readonly cost: TUsageCost;
  /** Who spent it; absent for the main thread. */
  readonly source?: IUsageSource;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function readSessionUsageRecords(history: readonly IHistoryEntry[]): ISessionUsageRecord[] {
  const records: ISessionUsageRecord[] = [];
  for (const entry of history) {
    if (entry.category !== 'event' || entry.type !== 'usage-summary') continue;
    if (typeof entry.data !== 'object' || entry.data === null) continue;
    const data = entry.data as {
      promptTokens?: unknown;
      completionTokens?: unknown;
      cost?: unknown;
      source?: IUsageSource;
    };
    const cost = readCostTotal(data.cost);
    records.push({
      promptTokens: count(data.promptTokens),
      completionTokens: count(data.completionTokens),
      // A record whose cost is unknown and that does not count what it left out is one unpriced part.
      cost:
        cost.status === 'unknown' && cost.unpriced === undefined
          ? { status: 'unknown', unpriced: 1 }
          : cost,
      ...(data.source !== undefined ? { source: data.source } : {}),
    });
  }
  return records;
}
