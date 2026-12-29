import type { IResourceEvent, ISupplyCatalog, IUsage, TRunStatus } from '../contracts/index.js';
import { DomainError } from '../kernel/errors.js';

export interface ISupplyMeasure {
  quantities: Record<string, number>;
  incomplete: boolean;
}

/** Only the capability owner interprets counters. A ceiling is incremental to the confirmed work. */
export interface ISupplyPolicy {
  catalog: ISupplyCatalog;
  measure(capability: string, usage: IUsage, status: TRunStatus): ISupplyMeasure;
  application(event: Pick<IResourceEvent, 'service' | 'outcome'>): ISupplyMeasure;
  ceiling(detail: IUsage['detail']): Record<string, number> | null;
}

/** Keep all prices exact to a billionth of a won. Never round individual events or projects. */
export function priceBook(catalog: ISupplyCatalog) {
  const rates = new Map<string, bigint>();
  function add(key: string, value: number) {
    if (!Number.isSafeInteger(value) || value < 0 || rates.has(key))
      throw new DomainError('invalid_request', 'Invalid supply price');
    rates.set(key, BigInt(value));
  }
  for (const [key, rate] of Object.entries(catalog.ratesKrwPerUnit)) add(key, rate * 1e9);
  for (const [key, rate] of Object.entries(catalog.ratesKrwPerMillionTokens)) {
    add(key, rate * 1000);
    add(
      'long' + key.charAt(0).toUpperCase() + key.slice(1),
      rate * 1000 * catalog.longContext.allTokenRatesMultiplier,
    );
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
