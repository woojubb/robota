import { calculateModelCost, lookupModelPrice } from '@robota-sdk/agent-core';

/**
 * Returns the USD cost of a usage record's token totals, or undefined if the model is not in the
 * price registry. Delegates to agent-core (`calculateModelCost`); this package owns
 * only the command-facing display helpers below. A model priced by one request's prompt length has
 * no cost from a total that may span several requests, so it stays unpriced rather than overstated.
 */
export function calculateCost(
  modelId: string,
  inputTokens: number,
  outputTokens: number,
): number | undefined {
  if (lookupModelPrice(modelId)?.longPrompt !== undefined) return undefined;
  return calculateModelCost(modelId, inputTokens, outputTokens);
}

/** Format a USD amount for display (e.g. "$0.0043"). */
export function formatUsd(amount: number): string {
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  if (amount < 1) return `$${amount.toFixed(3)}`;
  return `$${amount.toFixed(2)}`;
}

/** Format a token count with comma separators (e.g. "45,000"). */
export function formatTokens(count: number): string {
  return count.toLocaleString('en-US');
}
