import { foldCalls, type TProviderCallObservation } from '@robota-sdk/agent-core';
import type { IUsage } from '@robota-sdk/agent-platform';
import { modelSupply, type IModelSupply } from './model-supply.js';

/**
 * What a set of settled model calls used. One unit is one token of the calls whose adapter stated
 * complete counts. `chargeMicroUsd` sums only what the provider itself stated it debited, never an
 * estimate, and `unstatedCharges` counts the calls that sum leaves out, so a part never reads as the
 * whole.
 */
export function callsUsage(
  calls: readonly TProviderCallObservation[],
  supply?: IModelSupply,
): IUsage {
  // Remove estimates before the fold. Otherwise one estimated call makes every billed part of
  // the same turn indistinguishable from an estimate.
  const observed = calls.map((call): TProviderCallObservation =>
    'cost' in call && call.cost.status === 'estimated'
      ? { ...call, cost: { status: 'unknown', reason: 'charge-unavailable' } }
      : call,
  );
  const {
    calls: counted,
    usageUnknown,
    promptTokens,
    completionTokens,
    cost,
  } = foldCalls(observed);
  const unstated = cost.status === 'billed' ? (cost.unpriced ?? 0) : counted;
  const charge = {
    modelCalls: counted,
    ...(supply ? modelSupply(observed, supply) : {}),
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
