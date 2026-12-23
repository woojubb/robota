import type { IModelPrice } from '../context/call-cost';
import type { TUniversalValue } from './types';

/** Where a published fact was read, and when. */
export interface ISourceDated {
  /** ISO date the source was read. */
  readonly verifiedAt: string;
  readonly sourceUrl: string;
}

/** How much one request to a model may carry. An absent member was stated by nobody. */
export interface IModelLimits {
  readonly contextWindow?: number;
  /** The most input one request may carry, where the source states one: it can be less than the window. */
  readonly maxInput?: number;
  readonly maxOutput?: number;
}

/** Per-fact tables an adapter's package verified, by exact model ID: siblings of the effort table. */
export interface IProviderModelLimitsTable extends ISourceDated {
  readonly models: Readonly<Record<string, IModelLimits>>;
}

export interface IProviderModelPriceTable extends ISourceDated {
  readonly models: Readonly<Record<string, IModelPrice>>;
}

/**
 * What a provider instance states about the model a request for `model` in the run `executionId` goes to.
 * Optional, and silence is never a number: an absent method and an undefined answer both mean nobody stated the fact.
 * A provider that can answer on another model answers for the entry its route names; every other provider ignores executionId.
 */
export interface IModelFactsPort {
  modelLimits?(model: string, executionId?: string): IModelLimits | undefined;
  modelPrice?(model: string, executionId?: string): IModelPrice | undefined;
}

/** What whoever builds a provider states about one model at its own endpoint. It answers first. */
export interface IStatedModelFacts extends IModelLimits {
  readonly price?: IModelPrice;
}

export type TStatedModels = Readonly<Record<string, IStatedModelFacts>>;

type TRecord = Record<string, TUniversalValue>;

function isPlainObject(value: TUniversalValue | undefined): value is TRecord {
  return (
    value !== null &&
    value !== undefined &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

function fail(providerName: string, path: string, problem: string): never {
  throw new Error(`Provider ${providerName} option models.${path} ${problem}`);
}

function readCount(providerName: string, path: string, value: TUniversalValue | undefined): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    return fail(providerName, path, 'must be a positive safe integer');
  }
  return value;
}

function readRate(providerName: string, path: string, value: TUniversalValue | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return fail(providerName, path, 'must be a non-negative finite number');
  }
  return value;
}

const RATE_KEYS = [
  'inputPerMillion',
  'outputPerMillion',
  'cacheReadPerMillion',
  'cacheWritePerMillion',
] as const;

function readRates(
  providerName: string,
  path: string,
  value: TUniversalValue | undefined,
  extraKey: string | undefined,
): Record<string, number> {
  if (!isPlainObject(value)) return fail(providerName, path, 'must be an object');
  const out: Record<string, number> = {};
  for (const [key, entry] of Object.entries(value)) {
    const isRate = (RATE_KEYS as readonly string[]).includes(key);
    if (!isRate && key !== extraKey) return fail(providerName, `${path}.${key}`, 'is unknown');
    out[key] =
      key === extraKey
        ? readCount(providerName, `${path}.${key}`, entry)
        : readRate(providerName, `${path}.${key}`, entry);
  }
  for (const required of ['inputPerMillion', 'outputPerMillion']) {
    if (out[required] === undefined)
      return fail(providerName, `${path}.${required}`, 'is required');
  }
  return out;
}

function readUnitRates(
  providerName: string,
  path: string,
  value: TUniversalValue | undefined,
): Record<string, number> {
  if (!isPlainObject(value)) return fail(providerName, path, 'must be an object');
  const out: Record<string, number> = Object.create(null);
  for (const [unit, rate] of Object.entries(value)) {
    out[unit] = readRate(providerName, `${path}.${unit}`, rate);
  }
  return out;
}

function readPrice(
  providerName: string,
  path: string,
  value: TUniversalValue | undefined,
): IModelPrice {
  if (!isPlainObject(value)) return fail(providerName, path, 'must be an object');
  const { longPrompt, unitRates, ...rest } = value;
  const tokenPrice = readRates(providerName, path, rest, undefined) as unknown as IModelPrice;
  const price: IModelPrice =
    unitRates === undefined
      ? tokenPrice
      : { ...tokenPrice, unitRates: readUnitRates(providerName, `${path}.unitRates`, unitRates) };
  if (longPrompt === undefined) return price;
  const tier = readRates(providerName, `${path}.longPrompt`, longPrompt, 'aboveInputTokens');
  if (tier['aboveInputTokens'] === undefined) {
    return fail(providerName, `${path}.longPrompt.aboveInputTokens`, 'is required');
  }
  return { ...price, longPrompt: tier as unknown as NonNullable<IModelPrice['longPrompt']> };
}

/**
 * Reads a profile's options.models: an object keyed by model ID whose values carry contextWindow, maxInput and
 * maxOutput (positive safe integers) and price (IModelPrice). It reads only the options it is handed.
 * An unknown key or a mistyped value throws, naming the provider and the key.
 */
export function readStatedModelsOption(
  providerName: string,
  options: Record<string, TUniversalValue> | undefined,
): TStatedModels | undefined {
  const value = options?.['models'];
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) {
    throw new Error(`Provider ${providerName} option models must be an object keyed by model ID`);
  }
  const result: Record<string, IStatedModelFacts> = Object.create(null);
  for (const [model, entry] of Object.entries(value)) {
    if (!isPlainObject(entry)) return fail(providerName, model, 'must be an object');
    const facts: { -readonly [K in keyof IStatedModelFacts]: IStatedModelFacts[K] } = {};
    for (const [key, field] of Object.entries(entry)) {
      const path = `${model}.${key}`;
      if (key === 'contextWindow' || key === 'maxInput' || key === 'maxOutput') {
        facts[key] = readCount(providerName, path, field);
      } else if (key === 'price') {
        facts.price = readPrice(providerName, path, field);
      } else {
        fail(providerName, path, 'is an unknown key');
      }
    }
    result[model] = facts;
  }
  return result;
}
