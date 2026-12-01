/**
 * Model pricing registry.
 *
 * Sibling of `models.ts`. Provider packages contribute the list prices of the models they own
 * through `registerModelPrices`; this file holds the mechanism and no vendor's prices, because core
 * must not branch on concrete provider or model names. Consumers that compute or estimate cost
 * (cost display, budget/rate limiting) read from here rather than embedding their own tables.
 *
 * Prices are USD per 1,000,000 tokens.
 */

import { createLogger } from '../utils/logger';

const logger = createLogger('agent-core:model-pricing');

/**
 * One set of per-million-token rates. A cache rate the provider does not declare means that part
 * of the prompt bills at the input rate (no discount or premium declared).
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
  /** Rates for a request whose whole prompt (cache reads and writes included) exceeds `aboveInputTokens`. */
  longPrompt?: IModelRates & { aboveInputTokens: number };
}

/**
 * The prompt-cache part of one request's usage. Both counts are subsets of the request's prompt
 * (not additions to it); an absent count means none was reported.
 */
export interface IPromptCacheUsage {
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

const TOKENS_PER_MILLION = 1_000_000;
const TOKENS_PER_THOUSAND = 1_000;
const BLEND_DIVISOR = 2;

/** A price contributed for one API model ID. */
export interface IModelPriceDefinition extends IModelPrice {
  id: string;
}

/**
 * @deprecated Use {@link lookupModelPrice} to read a price and {@link registerModelPrices} to contribute one.
 * This export exposes the live registry for SDK consumers that check exact model IDs.
 */
export const MODEL_PRICES: Record<string, IModelPrice> = Object.create(null);

/**
 * Contribute prices from the package that owns the models. The last registration wins; a
 * CONFLICTING one is announced first because two owners disagreeing means one is wrong.
 * Re-registering identical values (a provider constructed twice) says nothing.
 */
export function registerModelPrices(...definitions: IModelPriceDefinition[]): void {
  for (const definition of definitions) {
    const existing = lookupModelPrice(definition.id);
    if (existing && !samePrice(existing, definition)) {
      logger.warn(
        `Model "${definition.id}" was already registered with a different price ` +
          `(input ${existing.inputPerMillion} -> ${definition.inputPerMillion}, ` +
          `output ${existing.outputPerMillion} -> ${definition.outputPerMillion}, ` +
          'cache-rate or prompt-length-tier differences are not shown). ' +
          'The later registration wins; one of the two owners is wrong.',
      );
    }
    MODEL_PRICES[definition.id] = definition;
  }
}

function sameRates(a: IModelRates, b: IModelRates): boolean {
  return (
    a.inputPerMillion === b.inputPerMillion &&
    a.outputPerMillion === b.outputPerMillion &&
    a.cacheReadPerMillion === b.cacheReadPerMillion &&
    a.cacheWritePerMillion === b.cacheWritePerMillion
  );
}

function samePrice(a: IModelPrice, b: IModelPrice): boolean {
  if (!sameRates(a, b)) return false;
  const x = a.longPrompt;
  const y = b.longPrompt;
  if (!x || !y) return x === y;
  return x.aboveInputTokens === y.aboveInputTokens && sameRates(x, y);
}

/** Forget contributed prices. Exposed for tests and for hosts that rebuild a registry. */
export function clearRegisteredModelPrices(): void {
  for (const id of Object.keys(MODEL_PRICES)) delete MODEL_PRICES[id];
}

/** The registered price of a model, or undefined when no package registered one. */
export function lookupModelPrice(modelId: string): IModelPrice | undefined {
  return Object.hasOwn(MODEL_PRICES, modelId) ? MODEL_PRICES[modelId] : undefined;
}

function validCount(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

/**
 * Exact USD cost of ONE request, or undefined if the model is unknown or the usage is
 * inconsistent. `inputTokens` is that request's whole prompt; `cache` carries the parts of it
 * served from (read) or written to (write) the provider's prompt cache. Those parts bill at the
 * model's cache rates, and a cache rate the model does not declare bills at its input rate. A
 * count that is not a finite number >= 0, or cache parts that together exceed the prompt, have no
 * price. A model with a prompt-length tier prices every rate at the tier once the whole prompt
 * exceeds its threshold. A caller with several requests prices each and sums, because a total
 * priced as one request overstates a tiered model.
 */
export function calculateModelCost(
  modelId: string,
  inputTokens: number,
  outputTokens: number,
  cache?: IPromptCacheUsage,
): number | undefined {
  const price = lookupModelPrice(modelId);
  if (!price) return undefined;
  const read = cache?.cacheReadTokens ?? 0;
  const write = cache?.cacheWriteTokens ?? 0;
  if (![inputTokens, outputTokens, read, write].every(validCount) || read + write > inputTokens) {
    return undefined;
  }
  const rates: IModelRates =
    price.longPrompt && inputTokens > price.longPrompt.aboveInputTokens ? price.longPrompt : price;
  return (
    ((inputTokens - read - write) * rates.inputPerMillion +
      read * (rates.cacheReadPerMillion ?? rates.inputPerMillion) +
      write * (rates.cacheWritePerMillion ?? rates.inputPerMillion) +
      outputTokens * rates.outputPerMillion) /
    TOKENS_PER_MILLION
  );
}

/**
 * Blended USD-per-1000-tokens rate for budget estimation when an input/output split is not
 * available (e.g. rate limiting). Averages the input and output per-million prices. Returns
 * undefined if the model is unknown so callers can apply their own fallback rate. Uses the base
 * rates only (a prompt-length tier is ignored): it is a budget estimate without a request split.
 */
export function estimateBlendedCostPer1000(modelId: string): number | undefined {
  const price = lookupModelPrice(modelId);
  if (!price) return undefined;
  return (price.inputPerMillion + price.outputPerMillion) / BLEND_DIVISOR / TOKENS_PER_THOUSAND;
}
