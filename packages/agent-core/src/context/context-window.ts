import type { IModelFactsPort } from '../interfaces/model-facts';

/**
 * The window a run is planned against: the host's stated budget, else what the provider declares for
 * `model` on this run's route. Nothing stated and nothing declared is undefined, and a reader then
 * applies no window-relative policy. `executionId` lets a routing provider answer for the model that
 * is actually serving the run.
 */
export function resolveContextWindow(
  stated: number | undefined,
  provider: Pick<IModelFactsPort, 'modelLimits'> | undefined,
  model: string,
  executionId?: string,
): number | undefined {
  if (isWindow(stated)) return stated;
  const declared = provider?.modelLimits?.(model, executionId)?.contextWindow;
  return isWindow(declared) ? declared : undefined;
}

function isWindow(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
