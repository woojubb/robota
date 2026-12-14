import type { PricePolicy } from '@robota-sdk/agent-roundtable';

/**
 * A pricing policy whose stored cost for a settled call is the charge its runtime attested, taken
 * from the call's own settled facts. A call with no charge is stored unpriced, never as free. A
 * call's bound, which is set aside before any charge exists, is priced by the host's own `bound`.
 */
export function settledCallPricing(options: {
  version: string;
  bound?: PricePolicy['bound'];
}): PricePolicy {
  return {
    version: options.version,
    cost: (record) => (record.status === 'settled' ? (record.charge ?? null) : null),
    ...(options.bound ? { bound: options.bound } : {}),
  };
}
