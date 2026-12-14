import { foldCallsByModel } from '@robota-sdk/agent-core';

import type { IModelCallTotals, TProviderCallObservation } from '@robota-sdk/agent-core';

/** Collects the settled provider calls of one child run and folds them by the model that answered. */
export interface IChildSpendCollector {
  /** The child session's `onProviderCall`. */
  readonly observe: (observation: TProviderCallObservation) => void;
  /** The calls folded by model with core's fold; absent when no call named a model to fold under. */
  spendByModel(): IModelCallTotals[] | undefined;
}

export function createChildSpendCollector(): IChildSpendCollector {
  const calls: TProviderCallObservation[] = [];
  return {
    observe: (observation) => {
      calls.push(observation);
    },
    spendByModel: () => {
      const folded = foldCallsByModel(calls);
      return folded.length > 0 ? folded : undefined;
    },
  };
}
