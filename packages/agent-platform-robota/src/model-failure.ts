import { classifyProviderFailure, type TProviderFailureReason } from '@robota-sdk/agent-core';

/**
 * The names a run's reason uses, kept here rather than derived from the classification's own words:
 * callers branch on them, so a kind added upstream must fail this typecheck instead of reaching them.
 */
const NAMES: Record<TProviderFailureReason, string> = {
  overloaded: 'model-overloaded',
  'service-unavailable': 'model-service-unavailable',
  'server-error': 'model-server-error',
  'model-unavailable': 'model-unavailable',
  authentication: 'model-authentication',
  billing: 'model-billing',
  'rate-limit': 'model-rate-limit',
  'invalid-request': 'model-invalid-request',
  network: 'model-network',
  aborted: 'model-aborted',
  unknown: 'model-error',
};

export interface IModelFailure {
  /** `<capability>/<name>`: the kind of failure only, never the provider's own text. */
  reason: string;
  /** False when the error says nothing of its kind, so it may not have come from the model at all. */
  known: boolean;
}

export function modelFailure(
  capability: 'agent.run' | 'agent.turn',
  error: unknown,
): IModelFailure {
  const { reason } = classifyProviderFailure(error);
  return { reason: `${capability}/${NAMES[reason]}`, known: reason !== 'unknown' };
}
