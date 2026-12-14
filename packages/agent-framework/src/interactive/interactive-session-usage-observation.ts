import { foldCallsByModel, foldCosts, randomId } from '@robota-sdk/agent-core';

import type { IUsageSnapshot } from './types.js';
import type {
  IHistoryEntry,
  IModelCallTotals,
  ITokenUsage,
  TProviderCallObservation,
} from '@robota-sdk/agent-core';
import type {
  IUsageModelShare,
  IUsageObservation,
  IUsageSource,
} from '@robota-sdk/agent-interface/analytics';
import type { Session } from '@robota-sdk/agent-session';

function usageSurface(driverId: string | undefined): IUsageObservation['surface'] {
  if (driverId === 'app') return 'desktop-app';
  if (driverId?.includes('browser') || driverId?.includes('web')) return 'browser';
  if (driverId?.startsWith('peer:') || driverId?.startsWith('remote')) return 'remote';
  if (driverId === undefined || driverId === 'owner') return 'cli';
  return 'unknown';
}

/** The source a turn of the main thread is recorded under. */
export const MAIN_TURN_SOURCE: IUsageSource = { scope: 'main', label: 'main thread' };

/**
 * Project one priced unit (a turn, a side call, a child run) into the canonical content-free
 * analytics observation. `turnId` is the turn the unit is, or ran inside.
 */
export function createUsageObservationEntry(input: {
  usageObservationId: string;
  turnId?: string;
  source: IUsageSource;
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
    id: `usage-observation_${input.usageObservationId}`,
    timestamp: new Date(),
    category: 'event',
    type: 'usage-observation',
    data: {
      usageObservationId: input.usageObservationId,
      ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
      source: input.source,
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
    },
  };
}

/**
 * The observation a finished child run (a subagent or background task) leaves in the parent
 * history, so the usage report attributes its spend to it and not to the main thread. The run's
 * calls folded by model give one share per model and the folded cost; a run that could not report
 * them states tokens only, and its cost is one unpriced part.
 */
export function createChildRunUsageEntry(
  run: { usage?: ITokenUsage; spendByModel?: readonly IModelCallTotals[] },
  source: IUsageSource,
): IHistoryEntry<IUsageObservation> {
  const spend = run.spendByModel;
  const tokens =
    run.usage ??
    (spend === undefined
      ? undefined
      : {
          promptTokens: spend.reduce((sum, model) => sum + model.promptTokens, 0),
          completionTokens: spend.reduce((sum, model) => sum + model.completionTokens, 0),
          totalTokens: spend.reduce((sum, model) => sum + model.totalTokens, 0),
        });
  return createUsageObservationEntry({
    usageObservationId: `${source.scope}_${source.id ?? randomId()}`,
    source,
    outcome: 'success',
    ...(spend !== undefined && {
      modelShares: spend.map(
        ({ providerId, modelId, promptTokens, completionTokens, totalTokens, cost }) => ({
          providerId,
          modelId,
          promptTokens,
          completionTokens,
          totalTokens,
          cost,
        }),
      ),
    }),
    usage: {
      // A model's totals leave out its calls whose usage was not complete.
      kind: spend?.some((model) => model.usageUnknown > 0) ? 'estimated' : 'exact',
      scope: 'turn',
      totalTokens: tokens?.totalTokens ?? 0,
      promptTokens: tokens?.promptTokens ?? 0,
      completionTokens: tokens?.completionTokens ?? 0,
      contextUsedTokens: 0,
      cost:
        spend === undefined
          ? { status: 'unknown', unpriced: 1 }
          : foldCosts(spend.map((model) => model.cost)),
    },
  });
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
      usageObservationId: observation.turnId,
      source: MAIN_TURN_SOURCE,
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
    modelShares: groups.map(({ providerId, modelId, cost, promptTokens, completionTokens, totalTokens }) => ({
      providerId,
      modelId,
      promptTokens,
      completionTokens,
      totalTokens,
      cost,
    })),
  };
}
