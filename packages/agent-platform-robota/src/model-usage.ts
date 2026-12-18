import { foldCalls, type TProviderCallObservation } from '@robota-sdk/agent-core';
import type { IUsage } from '@robota-sdk/agent-platform';

/**
 * What a set of settled model calls used. One unit is one token of the calls whose adapter stated
 * complete counts. `chargeMicroUsd` sums only what the provider itself stated it debited, never an
 * estimate, and `unstatedCharges` counts the calls that sum leaves out, so a part never reads as the
 * whole.
 */
export function callsUsage(calls: readonly TProviderCallObservation[]): IUsage {
  const { calls: counted, usageUnknown, promptTokens, completionTokens, cost } = foldCalls(calls);
  const unstated = cost.status === 'billed' ? (cost.unpriced ?? 0) : counted;
  const charge = {
    ...(cost.status === 'billed' ? { chargeMicroUsd: cost.amountMicroUsd } : {}),
    ...(unstated > 0 ? { unstatedCharges: unstated } : {}),
  };
  return counted === usageUnknown
    ? { units: 0, detail: charge, status: 'unknown' }
    : {
        units: promptTokens + completionTokens,
        detail: { promptTokens, completionTokens, ...charge },
        status: 'reported',
      };
}
