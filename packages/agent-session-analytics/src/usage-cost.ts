import { foldCosts, readCostTotal } from '@robota-sdk/agent-core';

import type { TUsageCost } from '@robota-sdk/agent-interface/analytics';

const MICRO_USD_PER_USD = 1_000_000;
const COST_DECIMAL_PLACES = 4;
const SMALLEST_SHOWN_USD = 0.0001;

/**
 * A stored cost as one part of a larger total. The value is read through core's reader, so a
 * malformed cost is unknown; an unknown cost that does not say how many parts it left out is one
 * part, so the total that folds it never reads as complete.
 */
export function costPart(value: unknown): TUsageCost {
  const cost = readCostTotal(value);
  return cost.status === 'unknown' && cost.unpriced === undefined
    ? { status: 'unknown', unpriced: 1 }
    : cost;
}

/** The total of stored costs: the sum of the priced parts, with how many parts were unpriced. */
export function sumCosts(parts: readonly TUsageCost[]): TUsageCost {
  return foldCosts(parts);
}

/** A cost amount in USD for display; a nonzero amount below the smallest shown one is never shown as zero. */
export function formatMicroUsd(amountMicroUsd: number): string {
  const usd = amountMicroUsd / MICRO_USD_PER_USD;
  if (amountMicroUsd > 0 && usd < SMALLEST_SHOWN_USD) {
    return `<$${SMALLEST_SHOWN_USD.toFixed(COST_DECIMAL_PLACES)}`;
  }
  return `$${usd.toFixed(COST_DECIMAL_PLACES)}`;
}

/**
 * A cost as text a person reads: the amount with its status, and how many parts it left out.
 * Nothing priced reads `unknown`.
 */
export function formatUsageCost(cost: TUsageCost): string {
  const unpriced = cost.unpriced === undefined ? '' : `${cost.unpriced} unpriced`;
  if (cost.status === 'unknown') return unpriced === '' ? 'unknown' : `unknown (${unpriced})`;
  const detail = unpriced === '' ? cost.status : `${cost.status}, ${unpriced}`;
  return `${formatMicroUsd(cost.amountMicroUsd)} (${detail})`;
}
