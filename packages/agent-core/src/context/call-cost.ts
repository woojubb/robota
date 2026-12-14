/**
 * The one settled-call value kit: how a provider call's token counts and cost are read, summed and
 * estimated. Every reader of stated usage or stated cost uses these functions, so no two paths
 * disagree about what counts as complete.
 *
 * A cost is an integer number of micro-USD (millionths of a dollar), rounded up once where it is
 * stated.
 */

import type { ITokenUsageWithPromptCache } from '../interfaces/token-usage';
import type { TProviderCallCost, TProviderCallUsage } from '../interfaces/provider-settlement';
import type { TProviderCallObservation } from '../interfaces/provider-call-observation';

/**
 * One set of per-million-token rates (USD). A cache rate the provider does not declare means that
 * part of the prompt bills at the input rate (no discount or premium declared).
 */
export interface IModelRates {
  inputPerMillion: number;
  outputPerMillion: number;
  /** Rate for the part of the prompt served from the provider's prompt cache. */
  cacheReadPerMillion?: number;
  /** Rate for the part of the prompt the provider wrote into its prompt cache. */
  cacheWritePerMillion?: number;
}

export interface IModelPrice extends IModelRates {
  /**
   * USD per billable unit that is not a token (a hosted search, say), keyed by the adapter's own unit
   * name. A unit with no rate here is one the vendor's list price does not state: a call that used it
   * has no estimate.
   */
  unitRates?: Readonly<Record<string, number>>;
  /** Rates for a request whose whole prompt (cache reads and writes included) exceeds `aboveInputTokens`. */
  longPrompt?: IModelRates & { aboveInputTokens: number };
}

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
 * The value is untrusted, adapter-stated or stored: an object with any of the five counts and an
 * optional `incomplete: true` flag, or anything else. It is `complete` only when the prompt,
 * completion and total counts are token counts, the total is their sum, every present cache count is
 * a token count and the cache read and write together fit in the prompt. A claim that fails that
 * rule, or is flagged `incomplete`, is `partial` and carries only its individually valid counts. A
 * stored value that itself says `partial` is flagged `incomplete`, so reading it back never upgrades
 * it. A value with no valid count is `absent`.
 */
export function readCallUsage(value: unknown): TProviderCallUsage {
  if (typeof value !== 'object' || value === null) return { provenance: 'absent' };
  const raw: Record<string, unknown> = {};
  for (const key of USAGE_KEYS) raw[key] = readField(value, key);
  const incomplete =
    readField(value, 'incomplete') === true || readField(value, 'provenance') === 'partial';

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

/**
 * A stated USD charge as micro-USD, rounded up once like an estimate; undefined when the charge is
 * not a finite number >= 0 or does not fit a safe integer.
 */
export function usdToMicroUsd(usd: unknown): number | undefined {
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd < 0) return undefined;
  const microUsd = roundUpOnce(usd * 1_000_000);
  return isMicroUsdAmount(microUsd) ? microUsd : undefined;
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
 * The micro-USD the observed units add up to, or the reason there is no such amount: a count that is
 * not a whole number >= 0 is not evidence (`usage-incomplete`), and a unit with a count above zero
 * but no usable rate in the price cannot be priced (`unit-unpriced`). A unit counted zero costs
 * nothing and needs no rate.
 */
function unitMicroUsd(
  price: IModelPrice,
  units: Readonly<Record<string, number>> | undefined,
): number | 'usage-incomplete' | 'unit-unpriced' {
  const observed = Object.entries(units ?? {});
  if (observed.some(([, count]) => !isTokenCount(count))) return 'usage-incomplete';
  let microUsd = 0;
  for (const [unit, count] of observed) {
    if (count === 0) continue;
    const rate = Object.prototype.hasOwnProperty.call(price.unitRates ?? {}, unit)
      ? price.unitRates?.[unit]
      : undefined;
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0) return 'unit-unpriced';
    // A rate is USD per unit, so times 1e6 it is micro-USD per unit.
    microUsd += count * rate * 1_000_000;
  }
  return microUsd;
}

/**
 * The estimated cost of one call from a list price and its complete usage, in micro-USD rounded up
 * once. Cache reads and writes bill at their rates (the input rate when the price declares none)
 * and the rest of the prompt at the input rate; a price with a long-prompt tier uses the tier's
 * rates once the whole prompt exceeds its threshold, as a price table states it. Because
 * a rate is USD per million tokens, tokens times rate is already micro-USD; the one rounding is
 * applied to that sum. Without a price the cost is unknown (`no-rate`), as it is for a price with an
 * unusable rate; without complete usage it is unknown (`usage-incomplete`).
 *
 * `units` are the counts of billable things that are not tokens, by the adapter's unit name. Each
 * unit counted above zero adds its count times its rate to the same sum, and the estimate exists only
 * when every such unit has a usable rate: a unit the price does not rate leaves the cost unknown
 * (`unit-unpriced`) rather than silently free. A count that is not a whole number >= 0 leaves it
 * unknown (`usage-incomplete`), never dropped.
 */
export function estimateCallCost(
  price: IModelPrice | undefined,
  usage: TProviderCallUsage,
  units?: Readonly<Record<string, number>>,
): TProviderCallCost {
  if (
    price === undefined ||
    !usableRates(price) ||
    (price.longPrompt && !usableRates(price.longPrompt))
  ) {
    return { status: 'unknown', reason: 'no-rate' };
  }
  if (usage.provenance !== 'complete') return { status: 'unknown', reason: 'usage-incomplete' };
  const unitCost = unitMicroUsd(price, units);
  if (typeof unitCost === 'string') return { status: 'unknown', reason: unitCost };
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
    usage.completionTokens * rates.outputPerMillion +
    unitCost;
  const amountMicroUsd = roundUpOnce(microUsd);
  if (!isMicroUsdAmount(amountMicroUsd)) return { status: 'unknown', reason: 'no-rate' };
  return { status: 'estimated', amountMicroUsd };
}

/** What a set of calls used and cost, folded by {@link foldCalls}. */
export interface ICallTotals {
  /** The distinct calls folded: invoked calls and managed requests, each counted once by call ID. */
  readonly calls: number;
  /** The calls whose usage was not complete; their tokens are in none of the sums. */
  readonly usageUnknown: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  /** Present only when a folded call reported it. */
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly cost: TCostTotal;
}

/** The calls of one model, with the totals of just those calls. */
export interface IModelCallTotals extends ICallTotals {
  readonly providerId: string;
  readonly modelId: string;
}

/** Whether an observation is a call the provider was asked to answer (it has usage and a cost). */
function isPricedCall(
  call: TProviderCallObservation,
): call is Extract<TProviderCallObservation, { readonly usage: unknown }> {
  return call.kind === 'managed-request' || call.disposition === 'invoked';
}

/**
 * Fold observations into token and cost totals. A call reported twice is one call: the first report
 * counts. Only calls with usage and a cost take part; a cache hit or a refused call spent nothing.
 * Tokens sum only complete usage, and `usageUnknown` counts the calls left out of them; the cost is
 * {@link foldCosts} over every call, so one unknown cost shows in `cost.unpriced`.
 */
export function foldCalls(calls: Iterable<TProviderCallObservation>): ICallTotals {
  const seen = new Set<string>();
  const costs: TProviderCallCost[] = [];
  let counted = 0;
  let usageUnknown = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let cacheReadTokens: number | undefined;
  let cacheWriteTokens: number | undefined;
  for (const call of calls) {
    if (!isPricedCall(call) || seen.has(call.callId)) continue;
    seen.add(call.callId);
    counted += 1;
    costs.push(call.cost);
    const { usage } = call;
    if (usage.provenance !== 'complete') {
      usageUnknown += 1;
      continue;
    }
    promptTokens += usage.promptTokens;
    completionTokens += usage.completionTokens;
    if (usage.cacheReadTokens !== undefined) {
      cacheReadTokens = (cacheReadTokens ?? 0) + usage.cacheReadTokens;
    }
    if (usage.cacheWriteTokens !== undefined) {
      cacheWriteTokens = (cacheWriteTokens ?? 0) + usage.cacheWriteTokens;
    }
  }
  return {
    calls: counted,
    usageUnknown,
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    ...(cacheReadTokens !== undefined && { cacheReadTokens }),
    ...(cacheWriteTokens !== undefined && { cacheWriteTokens }),
    cost: foldCosts(costs),
  };
}

/**
 * Fold observations per model, in the order each model first appears. A call that names no model
 * (an invoked call whose adapter did not say) belongs to none of them.
 */
export function foldCallsByModel(calls: Iterable<TProviderCallObservation>): IModelCallTotals[] {
  const groups = new Map<
    string,
    { providerId: string; modelId: string; calls: TProviderCallObservation[] }
  >();
  for (const call of calls) {
    if (!isPricedCall(call) || call.modelId === undefined) continue;
    const key = `${call.providerId}\u0000${call.modelId}`;
    const group = groups.get(key) ?? {
      providerId: call.providerId,
      modelId: call.modelId,
      calls: [],
    };
    group.calls.push(call);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ providerId, modelId, calls: own }) => ({
    providerId,
    modelId,
    ...foldCalls(own),
  }));
}
