/**
 * The one settled-call value kit: how a provider call's token counts and cost are read, summed and
 * estimated. Every reader of stated usage or stated cost uses these functions, so no two paths
 * disagree about what counts as complete.
 *
 * A cost is an integer number of micro-USD (millionths of a dollar), rounded up once where it is
 * stated.
 */

import type { ITokenUsageWithPromptCache } from '../interfaces/provider';
import type { TProviderCallCost, TProviderCallUsage } from '../interfaces/provider-settlement';
import type { IModelPrice, IModelRates } from './model-pricing';

/** A token count: a safe integer >= 0. */
export function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** An amount of micro-USD: a safe integer >= 0. */
export function isMicroUsdAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

const USAGE_KEYS = [
  'promptTokens',
  'completionTokens',
  'totalTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
] as const;

function readField(source: object, key: string): unknown {
  try {
    return (source as Record<string, unknown>)[key];
  } catch {
    // allow-fallback: a hostile getter on stated usage reads as a missing count
    return undefined;
  }
}

/**
 * Read stated token counts into a provenance. Never throws.
 *
 * The value is untrusted or adapter-stated: an object with any of the five counts and an optional
 * `incomplete: true` flag, or anything else. It is `complete` only when the prompt, completion and
 * total counts are token counts, the total is their sum, every present cache count is a token count
 * and the cache read and write together fit in the prompt. A claim that fails that rule, or is
 * flagged `incomplete`, is `partial` and carries only its individually valid counts. A value with
 * no valid count is `absent`.
 */
export function readCallUsage(value: unknown): TProviderCallUsage {
  if (typeof value !== 'object' || value === null) return { provenance: 'absent' };
  const raw: Record<string, unknown> = {};
  for (const key of USAGE_KEYS) raw[key] = readField(value, key);
  const incomplete = readField(value, 'incomplete') === true;

  const valid: { -readonly [K in keyof ITokenUsageWithPromptCache]?: number } = {};
  for (const key of USAGE_KEYS) {
    if (isTokenCount(raw[key])) valid[key] = raw[key];
  }
  if (Object.keys(valid).length === 0) return { provenance: 'absent' };

  const { promptTokens, completionTokens, totalTokens, cacheReadTokens, cacheWriteTokens } = valid;
  const cachePresent = (key: 'cacheReadTokens' | 'cacheWriteTokens'): boolean =>
    raw[key] !== undefined;
  const cacheValid =
    (!cachePresent('cacheReadTokens') || cacheReadTokens !== undefined) &&
    (!cachePresent('cacheWriteTokens') || cacheWriteTokens !== undefined) &&
    promptTokens !== undefined &&
    (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0) <= promptTokens;
  const complete =
    !incomplete &&
    promptTokens !== undefined &&
    completionTokens !== undefined &&
    totalTokens !== undefined &&
    Number.isSafeInteger(promptTokens + completionTokens) &&
    totalTokens === promptTokens + completionTokens &&
    cacheValid;
  if (complete) {
    return {
      provenance: 'complete',
      promptTokens,
      completionTokens,
      totalTokens,
      ...(cacheReadTokens !== undefined && { cacheReadTokens }),
      ...(cacheWriteTokens !== undefined && { cacheWriteTokens }),
    };
  }
  return { provenance: 'partial', ...valid };
}

/**
 * A cost summed over calls, turns or reports. `unpriced` counts the calls whose cost was unknown
 * and is omitted when none were, so a total folds into a larger total without losing that count.
 */
export type TCostTotal = (
  { status: 'billed' | 'estimated'; amountMicroUsd: number } | { status: 'unknown' }
) & { unpriced?: number };

/** A total from stored or untrusted data; anything malformed is `{ status: 'unknown' }`. */
export function readCostTotal(value: unknown): TCostTotal {
  if (typeof value !== 'object' || value === null) return { status: 'unknown' };
  const status = readField(value, 'status');
  const amountMicroUsd = readField(value, 'amountMicroUsd');
  const unpricedField = readField(value, 'unpriced');
  const unpriced =
    isTokenCount(unpricedField) && unpricedField > 0 ? { unpriced: unpricedField } : {};
  if ((status === 'billed' || status === 'estimated') && isMicroUsdAmount(amountMicroUsd)) {
    return { status, amountMicroUsd, ...unpriced };
  }
  if (status === 'unknown') return { status: 'unknown', ...unpriced };
  return { status: 'unknown' };
}

/**
 * Fold call costs and totals into one total. The amount is the sum of the priced parts. The status
 * is `billed` only when every priced part is billed, `estimated` when any priced part is
 * estimated, and `unknown` when nothing is priced. `unpriced` counts one for each unknown call cost
 * plus the `unpriced` of each total, so folding calls into turns and turns into reports keeps the
 * count. A priced part whose amount is not a micro-USD amount, or would push the sum past the safe
 * integers, is counted as unpriced rather than summed.
 */
export function foldCosts(parts: Iterable<TProviderCallCost | TCostTotal>): TCostTotal {
  let amount = 0;
  let pricedParts = 0;
  let estimated = false;
  let unpriced = 0;
  for (const part of parts) {
    if (part.status === 'unknown') {
      unpriced += 'reason' in part ? 1 : isTokenCount(part.unpriced) ? part.unpriced : 0;
      continue;
    }
    const own = 'unpriced' in part && isTokenCount(part.unpriced) ? part.unpriced : 0;
    if (
      !isMicroUsdAmount(part.amountMicroUsd) ||
      !Number.isSafeInteger(amount + part.amountMicroUsd)
    ) {
      unpriced += own + 1;
      continue;
    }
    amount += part.amountMicroUsd;
    pricedParts += 1;
    unpriced += own;
    if (part.status === 'estimated') estimated = true;
  }
  const tail = unpriced > 0 ? { unpriced } : {};
  if (pricedParts === 0) return { status: 'unknown', ...tail };
  return { status: estimated ? 'estimated' : 'billed', amountMicroUsd: amount, ...tail };
}

/**
 * Relative slack that absorbs binary floating-point noise in a product of decimal rates and whole
 * token counts (0.07 * 100 is 7.000000000000001). It is far below the smallest genuine fraction of
 * a micro-USD such a product can have, so noise does not add a micro-USD and a real fraction still
 * rounds up.
 */
const FLOAT_NOISE = 1e-9;

function roundUpOnce(microUsd: number): number {
  const nearest = Math.round(microUsd);
  if (Math.abs(microUsd - nearest) <= FLOAT_NOISE * Math.max(1, Math.abs(microUsd))) return nearest;
  return Math.ceil(microUsd);
}

function validRate(rate: number | undefined): boolean {
  return rate === undefined || (Number.isFinite(rate) && rate >= 0);
}

function usableRates(rates: IModelRates): boolean {
  return (
    validRate(rates.inputPerMillion) &&
    validRate(rates.outputPerMillion) &&
    validRate(rates.cacheReadPerMillion) &&
    validRate(rates.cacheWritePerMillion)
  );
}

/**
 * The estimated cost of one call from a list price and its complete usage, in micro-USD rounded up
 * once. Cache reads and writes bill at their rates (the input rate when the price declares none)
 * and the rest of the prompt at the input rate; a price with a long-prompt tier uses the tier's
 * rates once the whole prompt exceeds its threshold, exactly as `calculateModelCost` does. Because
 * a rate is USD per million tokens, tokens times rate is already micro-USD; the one rounding is
 * applied to that sum. Without a price the cost is unknown (`no-rate`), as it is for a price with an
 * unusable rate; without complete usage it is unknown (`usage-incomplete`).
 */
export function estimateCallCost(
  price: IModelPrice | undefined,
  usage: TProviderCallUsage,
): TProviderCallCost {
  if (
    price === undefined ||
    !usableRates(price) ||
    (price.longPrompt && !usableRates(price.longPrompt))
  ) {
    return { status: 'unknown', reason: 'no-rate' };
  }
  if (usage.provenance !== 'complete') return { status: 'unknown', reason: 'usage-incomplete' };
  const read = usage.cacheReadTokens ?? 0;
  const write = usage.cacheWriteTokens ?? 0;
  const rates: IModelRates =
    price.longPrompt && usage.promptTokens > price.longPrompt.aboveInputTokens
      ? price.longPrompt
      : price;
  const microUsd =
    (usage.promptTokens - read - write) * rates.inputPerMillion +
    read * (rates.cacheReadPerMillion ?? rates.inputPerMillion) +
    write * (rates.cacheWritePerMillion ?? rates.inputPerMillion) +
    usage.completionTokens * rates.outputPerMillion;
  const amountMicroUsd = roundUpOnce(microUsd);
  if (!isMicroUsdAmount(amountMicroUsd)) return { status: 'unknown', reason: 'no-rate' };
  return { status: 'estimated', amountMicroUsd };
}
