import { createUsageSummaryEntry } from './interactive-session-execution.js';
import { createUsageObservationEntry } from './interactive-session-usage-observation.js';

import type { IUsageSnapshot } from './types.js';
import type { IHistoryEntry, TProviderCallObservation } from '@robota-sdk/agent-core';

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
function sideCallSource(purpose: string, modelId: string | undefined): IUsageSnapshot['source'] {
  switch (purpose) {
    case SIDE_CALL_PURPOSES.advisor:
      // Advice is reported per advisor model, so two advisors never read as one.
      return modelId === undefined
        ? { scope: 'tool', id: purpose, label: 'Advisor' }
        : { scope: 'tool', id: `${purpose}:${modelId}`, label: `Advisor (${modelId})` };
    case SIDE_CALL_PURPOSES.sessionTitle:
      return { scope: 'tool', id: purpose, label: 'Session title' };
    case SIDE_CALL_PURPOSES.permissionClassifier:
      return { scope: 'tool', id: purpose, label: 'Permission classifier' };
    case SIDE_CALL_PURPOSES.compaction:
      return { scope: 'tool', id: purpose, label: 'Compaction' };
    default:
      return { scope: 'tool', id: purpose, label: purpose };
  }
}

/**
 * The records a settled side call leaves in the session's history: the content-free observation
 * naming the provider and model that answered, and the usage summary the session totals count.
 * `undefined` when the call is not a side call; an empty list when it is one that left no counted
 * usage (it failed, never reached the adapter, or the adapter attested no usage). A charge the
 * route reported is the cost; without one the registered price answers, and without either the
 * cost stays unknown.
 */
export function sideCallUsageEntries(
  observation: TProviderCallObservation,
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
  const costUsd = cost.status === 'unknown' ? undefined : cost.amountMicroUsd / 1_000_000;
  const snapshot: IUsageSnapshot = {
    kind: 'exact',
    scope: 'turn',
    totalTokens: usage.totalTokens,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    contextUsedTokens: 0,
    contextMaxTokens: 0,
    contextUsedPercentage: 0,
    ...(costUsd !== undefined
      ? { costStatus: 'estimated' as const, costUsd }
      : { costStatus: 'unknown' as const }),
    ...(source !== undefined && { source }),
  };
  return [
    createUsageObservationEntry({
      turnId: `${observation.source.purpose}_${observation.callId}`,
      outcome: 'success',
      providerId: observation.providerId,
      ...(observation.modelId !== undefined && { modelId: observation.modelId }),
      usage: snapshot,
    }),
    createUsageSummaryEntry(snapshot),
  ];
}
