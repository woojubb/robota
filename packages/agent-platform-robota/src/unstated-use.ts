import { addUsage, type IUsage } from '@robota-sdk/agent-platform';

/**
 * What one model call may write when its request sets no bound. What a model thinks before it answers
 * counts against it, so a low one can be used up before the answer begins.
 */
export const DEFAULT_OUTPUT_TOKENS = 2_048;

/**
 * Units no provider stated, counted all the same so that a call nobody can state is not a free one.
 * `estimatedUnits` says how many of a usage's units are such an estimate.
 */
export const estimatedUse = (units: number): IUsage => ({
  units,
  detail: { estimatedUnits: units },
  status: 'unknown',
});

/** A call that stated neither its tokens nor its charge, counted as `units`. */
export const unstatedCall = (units: number): IUsage => {
  const call: IUsage = {
    units: 0,
    detail: { modelCalls: 1, unstatedCharges: 1 },
    status: 'reported',
  };
  return units > 0 ? addUsage(call, estimatedUse(units)) : call;
};

/**
 * The units a model call that ended without a reply counts as. Its prompt was sent and may be charged, so it
 * counts. Stopped by the run's own side, it may have written up to its bound by then, and that counts as
 * well, or stopping each call just before its end would make every answer free. Only a provider that
 * answered with an HTTP status instead of a reply took nothing on.
 */
export function failedCallUnits(
  error: unknown,
  call: { prompt: number; maxOutput: number; stopped: boolean },
): number {
  if (call.stopped) return call.prompt + call.maxOutput;
  return refused(error) ? 0 : call.prompt;
}

/**
 * A refusal is told by its status: a 4xx is the whole answer of an HTTP request the provider did not
 * take on. A failure in the middle of a stream has a kind but no status, since the status was sent before
 * it, and 408 and 499 speak of a request that was under way.
 */
function refused(error: unknown): boolean {
  const status = statusOf(error);
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 499;
}

/** The HTTP status an adapter kept, on the error or in its context, or on the error it wraps. */
function statusOf(error: unknown, depth = 0): number | undefined {
  if (error === null || typeof error !== 'object' || depth > 4) return undefined;
  const { status, context, originalError, cause } = error as Record<string, unknown>;
  const kept = status ?? (context as { status?: unknown } | undefined)?.status;
  return typeof kept === 'number' ? kept : statusOf(originalError ?? cause, depth + 1);
}
