import { requireTimerLimit } from '../utils/timer-limit.js';

import type { IHookErrorOutcome, THookDefinition } from './types.js';

const MS_PER_SECOND = 1000;

/**
 * The `timeout` of a hook definition, which is in seconds, as the milliseconds its timer is set to:
 * rounded up, because the product can be a fraction even for a whole number of milliseconds, as 2.01
 * times 1000 is.
 *
 * One that no timer can hold is a mistake in what the user wrote. The hook is not started and
 * reached no verdict, which is an outcome and not a throw: the hooks beside it still run, and an
 * enforcing event still fails closed.
 */
export function readHookTimeout(
  source: THookDefinition['type'],
  seconds: number,
): number | IHookErrorOutcome {
  try {
    return requireTimerLimit(
      `The timeout of a ${source} hook, ${seconds} seconds,`,
      Math.ceil(seconds * MS_PER_SECOND),
    );
  } catch (error) {
    return {
      outcome: 'error',
      source,
      kind: 'spawn-failure',
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}
