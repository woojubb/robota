import { calculateModelCost, foldCallsByModel } from '@robota-sdk/agent-core';

import type { IUsageSnapshot } from './types.js';
import type { IHistoryEntry, TProviderCallObservation } from '@robota-sdk/agent-core';
import type { IUsageModelShare, IUsageObservation } from '@robota-sdk/agent-interface/analytics';
import type { Session } from '@robota-sdk/agent-session';

function usageSurface(driverId: string | undefined): IUsageObservation['surface'] {
  if (driverId === 'app') return 'desktop-app';
  if (driverId?.includes('browser') || driverId?.includes('web')) return 'browser';
  if (driverId?.startsWith('peer:') || driverId?.startsWith('remote')) return 'remote';
  if (driverId === undefined || driverId === 'owner') return 'cli';
  return 'unknown';
}

/** Project a started turn into the canonical content-free analytics observation. */
export function createUsageObservationEntry(input: {
  turnId: string;
  outcome: IUsageObservation['outcome'];
  promptExecutionStartedAt?: string;
  promptExecutionEndedAt?: string;
  promptExecutionOutcome?: IUsageObservation['outcome'];
  promptExecutionTraceId?: string;
  promptExecutionSpanId?: string;
  providerId?: string;
  modelId?: string;
  modelShares?: readonly IUsageModelShare[];
  driverId?: string;
  surface?: IUsageObservation['surface'];
  usage?: IUsageSnapshot;
}): IHistoryEntry<IUsageObservation> {
  return {
    id: `usage-observation_${input.turnId}`,
    timestamp: new Date(),
    category: 'event',
    type: 'usage-observation',
    data: {
      usageObservationId: input.turnId,
      turnId: input.turnId,
      outcome: input.outcome,
      ...(input.promptExecutionStartedAt
        ? { promptExecutionStartedAt: input.promptExecutionStartedAt }
        : {}),
      ...(input.promptExecutionEndedAt
        ? { promptExecutionEndedAt: input.promptExecutionEndedAt }
        : {}),
      ...(input.promptExecutionOutcome
        ? { promptExecutionOutcome: input.promptExecutionOutcome }
        : {}),
      ...(input.promptExecutionTraceId
        ? { promptExecutionTraceId: input.promptExecutionTraceId }
        : {}),
      ...(input.promptExecutionSpanId
        ? { promptExecutionSpanId: input.promptExecutionSpanId }
        : {}),
      surface: input.surface ?? usageSurface(input.driverId),
      ...(input.providerId ? { providerId: input.providerId } : {}),
      ...(input.modelId ? { modelId: input.modelId } : {}),
      ...(input.modelShares ? { modelShares: input.modelShares } : {}),
      ...(input.usage ? { usage: input.usage } : {}),
      ...(input.usage?.source ? { source: input.usage.source } : {}),
    },
  };
}

/** Append one content-free observation for a top-level turn that acquired the execution claim. */
export function recordUsageObservation(
  history: IHistoryEntry[],
  session: Session,
  input: {
    turnId: string;
    outcome: IUsageObservation['outcome'];
    promptExecutionStartedAt?: string;
    promptExecutionEndedAt?: string;
    promptExecutionOutcome?: IUsageObservation['outcome'];
    promptExecutionTraceId?: string;
    promptExecutionSpanId?: string;
    driverId?: string;
    surface?: IUsageObservation['surface'];
    usage?: IUsageSnapshot;
    /** Which model answered, from the turn's own calls; see {@link attributeTurnModels}. */
    attribution?: ITurnModelAttribution;
  },
): void {
  const { attribution, ...observation } = input;
  const shares = attribution?.modelShares;
  // A turn split across models names none of them alone; its shares say who spent what.
  const providerId =
    shares !== undefined
      ? undefined
      : (attribution?.answeredBy?.providerId ?? session.getProviderId?.());
  const modelId =
    shares !== undefined ? undefined : (attribution?.answeredBy?.modelId ?? session.getModelId?.());
  history.push(
    createUsageObservationEntry({
      ...observation,
      ...(providerId ? { providerId } : {}),
      ...(modelId ? { modelId } : {}),
      ...(shares !== undefined ? { modelShares: shares } : {}),
    }),
  );
}

/** Who answered a turn: one model, or each model's part when it ran on more than one. */
export interface ITurnModelAttribution {
  answeredBy?: { providerId: string; modelId: string };
  modelShares?: IUsageModelShare[];
}

/** Use the reported charge or route estimate when present, keeping explicit unknown prices unknown. */
export function providerUsageCost(
  modelId: string | undefined,
  promptTokens: number,
  completionTokens: number,
  usage: {
    billedCostUsd?: number | null;
    estimatedCostUsd?: number | null;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  },
): number | undefined {
  const recordedCost = usage.billedCostUsd === undefined ? usage.estimatedCostUsd : usage.billedCostUsd;
  const cost =
    recordedCost === undefined && modelId
      ? calculateModelCost(modelId, promptTokens, completionTokens, usage)
      : recordedCost;
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

/**
 * Attribute a turn from the calls that answered in it. A turn on one model names it; a turn that
 * moved between models gets one share per model, with only that model's tokens and cost.
 */
export function attributeTurnModels(
  calls: readonly TProviderCallObservation[],
): ITurnModelAttribution {
  const answered = calls.filter(
    (call) =>
      call.kind === 'managed-request' || (call.disposition === 'invoked' && call.outcome === 'success'),
  );
  const groups = foldCallsByModel(answered);
  if (groups.length === 0) return {};
  if (groups.length === 1) {
    return { answeredBy: { providerId: groups[0]!.providerId, modelId: groups[0]!.modelId } };
  }
  return {
    modelShares: groups.map(({ providerId, modelId, usageUnknown, cost, ...totals }) => {
      // A share's cost is stated only when every one of its calls was counted and priced.
      const costUsd =
        usageUnknown === 0 && cost.status !== 'unknown' && cost.unpriced === undefined
          ? cost.amountMicroUsd / 1_000_000
          : undefined;
      return {
        providerId,
        modelId,
        promptTokens: totals.promptTokens,
        completionTokens: totals.completionTokens,
        totalTokens: totals.totalTokens,
        costStatus: costUsd !== undefined ? ('estimated' as const) : ('unknown' as const),
        ...(costUsd !== undefined ? { costUsd } : {}),
      };
    }),
  };
}
