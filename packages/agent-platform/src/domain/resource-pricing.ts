import type { IResourceReport, IResourceRow } from '../contracts/index.js';
import { parseResourceQuery } from '../contracts/schemas.js';

type TDimension = Pick<IResourceRow, 'service' | 'action' | 'unit' | 'source' | 'outcome'>;
export interface IResourceRates {
  version: string;
  /** Inclusive UTC dates during which this version applies. */
  from: string;
  to: string;
  /** Each price is in millionths of a dollar per block of native units, prorated. */
  rates: readonly (TDimension & { microUsd: number; per: number })[];
}

function identity({ service, action, unit, source, outcome }: TDimension) {
  return JSON.stringify([service, action, unit, source, outcome]);
}

function integer(value: number): bigint {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError('Expected a non-negative safe integer');
  return BigInt(value);
}

/** Pure scenario calculation. Match complete quantities to an explicit rate, never to a provider cost.
 * Round half up once per aggregate line, so splitting a run into segments cannot add rounding charges.
 */
export function previewResourceCharges(report: IResourceReport, schedule: IResourceRates) {
  const { from, to, projectId } = report;
  parseResourceQuery({ from, to });
  parseResourceQuery({ from: schedule.from, to: schedule.to });
  if (!schedule.version.trim() || from < schedule.from || to > schedule.to)
    throw new RangeError('Select dates covered by one rate version');
  const prices = new Map<string, { amount: bigint; per: bigint }>();
  for (const rate of schedule.rates) {
    const key = identity(rate);
    if (prices.has(key) || rate.per === 0)
      throw new RangeError('Each resource needs one unambiguous rate per positive block');
    prices.set(key, { amount: integer(rate.microUsd), per: integer(rate.per) });
  }
  let subtotal: bigint | null = null;
  const lines = report.rows.map((row) => {
    const { service, action, unit, source, outcome, quantity } = row;
    const line = { service, action, unit, source, outcome, quantity };
    const price = prices.get(identity(row));
    if (!price) return { ...line, amountMicroUsd: null, reason: 'no_rate' as const };
    if (quantity === null || row.quantityIncomplete)
      return { ...line, amountMicroUsd: null, reason: 'incomplete' as const };
    const amount = (integer(quantity) * price.amount + price.per / 2n) / price.per;
    subtotal = (subtotal ?? 0n) + amount;
    if (subtotal > BigInt(Number.MAX_SAFE_INTEGER))
      throw new RangeError('Preview exceeds safe precision');
    return { ...line, amountMicroUsd: Number(amount) };
  });
  return {
    projectId,
    from,
    to,
    version: schedule.version,
    lines,
    subtotalMicroUsd: subtotal === null ? null : Number(subtotal),
  };
}
