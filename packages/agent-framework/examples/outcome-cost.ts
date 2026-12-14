import type { IExecutionResult } from '../src/interactive/types.js';

/** A turn's cost in USD when every call of it was priced; null otherwise, so unknown pricing never reads as zero. */
export function pricedTurnUsd(usage: IExecutionResult['usage']): number | null {
  const cost = usage?.cost;
  if (cost === undefined || cost.status === 'unknown' || cost.unpriced !== undefined) return null;
  return cost.amountMicroUsd / 1_000_000;
}
