import { foldCosts } from '@robota-sdk/agent-core';

import { createUsageObservationEntry } from './interactive-session-usage-observation.js';

import type { IUsageSnapshot } from './types.js';
import type { IHistoryEntry, TProviderCallObservation } from '@robota-sdk/agent-core';
import type { IUsageSource } from '@robota-sdk/agent-interface/analytics';

/** The purposes the framework makes side calls for; each is also how its usage is named. */
export const SIDE_CALL_PURPOSES = {
  sessionTitle: 'session-title',
  advisor: 'advisor',
  permissionClassifier: 'permission-classifier',
  /** The purpose agent-session's compaction asks its summary under. */
  compaction: 'compaction',
} as const;

/**
 * How a side call's usage is named in the usage report: the purpose the call was made for, and the
 * label a person reads. A purpose this does not know reports under its own name.
 */
function sideCallSource(purpose: string, modelId: string | undefined): IUsageSource {
  switch (purpose) {
    case SIDE_CALL_PURPOSES.advisor:
      // Advice is reported per advisor model, so two advisors never read as one.
      return modelId === undefined
        ? { scope: 'side', id: purpose, label: 'Advisor' }
        : { scope: 'side', id: `${purpose}:${modelId}`, label: `Advisor (${modelId})` };
    case SIDE_CALL_PURPOSES.sessionTitle:
      return { scope: 'side', id: purpose, label: 'Session title' };
    case SIDE_CALL_PURPOSES.permissionClassifier:
      return { scope: 'side', id: purpose, label: 'Permission classifier' };
    case SIDE_CALL_PURPOSES.compaction:
      return { scope: 'side', id: purpose, label: 'Compaction' };
    default:
      return { scope: 'side', id: purpose, label: purpose };
  }
}

/**
 * The record a settled side call leaves in the session's history: one content-free observation
 * naming the provider and model that answered, with the usage and cost the call stated, and the
 * turn it ran inside when it did. `undefined` when the call is not a side call; an empty list when
 * it is one that left no counted usage (it failed, never reached the adapter, or the adapter
 * attested no usage). A charge the route reported is the cost; without one the registered price
 * answers, and without either the cost stays unknown.
 */
export function sideCallUsageEntries(
  observation: TProviderCallObservation,
  turnId?: string,
): IHistoryEntry[] | undefined {
  if (observation.kind !== 'call' || observation.source.kind !== 'side') return undefined;
  if (
    observation.disposition !== 'invoked' ||
    observation.outcome !== 'success' ||
    observation.usage.provenance !== 'complete'
  ) {
    return [];
  }
  const { usage, cost } = observation;
  const source = sideCallSource(observation.source.purpose, observation.modelId);
  const snapshot: IUsageSnapshot = {
    kind: 'exact',
    scope: 'turn',
    totalTokens: usage.totalTokens,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    contextUsedTokens: 0,
    cost: foldCosts([cost]),
  };
  return [
    createUsageObservationEntry({
      usageObservationId: `${observation.source.purpose}_${observation.callId}`,
      ...(turnId !== undefined && { turnId }),
      source,
      outcome: 'success',
      providerId: observation.providerId,
      ...(observation.modelId !== undefined && { modelId: observation.modelId }),
      usage: snapshot,
    }),
  ];
}
