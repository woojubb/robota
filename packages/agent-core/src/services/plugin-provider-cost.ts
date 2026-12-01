import { calculateModelCost } from '../context/model-pricing';
import { PROVIDER_CALL_EVENTS } from '../event-service/span-events';
import { callPluginHook } from './plugin-hook-dispatcher';

import type { TPluginProviderCallCost } from '../abstracts/abstract-plugin';
import type { TExecutionEventData } from '../interfaces/run-options';
import type { ILogger } from '../utils/logger';
import type { IExecutionContext } from './execution-types';
import type { TPluginWithHooks } from './plugin-hook-dispatcher';

export function pluginRunIdentity(context: IExecutionContext) {
  return {
    executionId: context.executionId,
    sessionId: context.budgetSessionId ?? context.sessionId ?? context.conversationId,
    ...(context.userId !== undefined && { userId: context.userId }),
  };
}

function isUsd(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function priceCall(observation: TExecutionEventData): TPluginProviderCallCost {
  const { usageProvenance, promptTokens, completionTokens, cacheReadTokens, cacheWriteTokens,
    billedCostUsd, estimatedCostUsd, modelId } = observation;
  if (usageProvenance !== 'complete') return { status: 'unknown' };
  if (billedCostUsd !== undefined) {
    return isUsd(billedCostUsd)
      ? { status: 'billed', costUsd: billedCostUsd }
      : { status: 'unknown' };
  }
  if (estimatedCostUsd !== undefined) {
    return isUsd(estimatedCostUsd)
      ? { status: 'estimated', costUsd: estimatedCostUsd }
      : { status: 'unknown' };
  }
  if (typeof modelId !== 'string' ||
      typeof promptTokens !== 'number' || typeof completionTokens !== 'number')
    return { status: 'unknown' };
  const estimated = calculateModelCost(modelId, promptTokens, completionTokens, {
    ...(typeof cacheReadTokens === 'number' && { cacheReadTokens }),
    ...(typeof cacheWriteTokens === 'number' && { cacheWriteTokens }),
  });
  return isUsd(estimated) ? { status: 'estimated', costUsd: estimated } : { status: 'unknown' };
}

/** Subscribe to the normal per-request completion, even without a host trace subscriber. */
export function observePluginProviderCosts(
  plugins: ReadonlyArray<TPluginWithHooks>,
  context: IExecutionContext,
  logger: ILogger,
): (() => Promise<void>) | undefined {
  if (!plugins.some((plugin) => plugin.afterProviderCallCost)) return undefined;
  const original = context.onExecutionEvent;
  const executionContext = pluginRunIdentity(context);
  const calls = new Map<string, TPluginProviderCallCost>();
  context.onExecutionEvent = (event, data) => {
    if (event === PROVIDER_CALL_EVENTS.COMPLETED && data['disposition'] === 'invoked' &&
        typeof data['callId'] === 'string' && !calls.has(data['callId']))
      calls.set(data['callId'], priceCall(data));
    original?.(event, data);
  };
  return async () => {
    for (const providerCallCost of calls.values())
      await callPluginHook(
        plugins, 'afterProviderCallCost', { executionContext, providerCallCost }, logger,
      );
  };
}
