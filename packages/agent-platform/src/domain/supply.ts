import type { IResourceEvent, ISupplyCatalog, IUsage, TRunStatus } from '../contracts/index.js';
import { DomainError } from '../kernel/errors.js';
import type { ISponsorship } from './settlement.js';

export interface ISupplyMeasure {
  quantities: Record<string, number>;
  incomplete: boolean;
}

/** Only the capability owner interprets counters. A ceiling is incremental to the confirmed work. */
export interface ISupplyPolicy extends ISponsorship {
  catalog: ISupplyCatalog;
  measure(capability: string, usage: IUsage, status: TRunStatus): ISupplyMeasure;
  application(event: Pick<IResourceEvent, 'service' | 'outcome'>): ISupplyMeasure;
  ceiling(detail: IUsage['detail']): Record<string, number> | null;
}

/** Interpret the catalog's decimal USD prices without multiplying binary fractions. */
function microUsd(rate: number): bigint {
  const [whole, fraction = ''] = String(rate).split('.');
  if (!Number.isFinite(rate) || rate < 0 || !/^\d+$/u.test(whole) || !/^\d{0,6}$/u.test(fraction))
    throw new DomainError('invalid_request', 'Expected a USD price with up to six decimal places');
  const amount = BigInt(whole + fraction.padEnd(6, '0'));
  if (amount > BigInt(Number.MAX_SAFE_INTEGER))
    throw new DomainError('invalid_request', 'USD price exceeds safe precision');
  return amount;
}

/** One micro-dollar per million tokens equals one pico-dollar per token. */
export function priceBook(catalog: ISupplyCatalog) {
  const multiplier = catalog.longContext.allTokenRatesMultiplier;
  if (catalog.currency !== 'USD' || !Number.isSafeInteger(multiplier) || multiplier < 1)
    throw new DomainError('invalid_request', 'Invalid USD supply schedule');
  const rates = new Map<string, bigint>();
  function add(key: string, value: bigint) {
    if (rates.has(key)) throw new DomainError('invalid_request', 'Duplicate supply price');
    rates.set(key, value);
  }
  for (const [key, rate] of Object.entries(catalog.ratesUsdPerUnit))
    add(key, microUsd(rate) * 1_000_000n);
  for (const [key, rate] of Object.entries(catalog.ratesUsdPerMillionTokens)) {
    const perToken = microUsd(rate);
    add(key, perToken);
    add('long' + key.charAt(0).toUpperCase() + key.slice(1), perToken * BigInt(multiplier));
  }
  function line(key: string, quantity: number) {
    const rate = rates.get(key);
    if (rate === undefined || !Number.isSafeInteger(quantity) || quantity < 0)
      throw new DomainError('invalid_request', 'Unpriced or invalid supply quantity');
    return rate * BigInt(quantity);
  }
  function total(quantities: Record<string, number>) {
    return Object.entries(quantities).reduce((sum, [key, count]) => sum + line(key, count), 0n);
  }
  return { line, total };
}
