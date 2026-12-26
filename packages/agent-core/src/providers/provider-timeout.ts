import { LONGEST_TIMER_MS } from '../utils/timer-limit.js';

/**
 * The one reading of a provider's `timeout` setting: what the idle bound of a call is set to and what
 * a provider built from settings is given. A number that is not positive or not finite sets none. One
 * longer than a timer holds is read as the longest a timer does, because the timer would otherwise
 * end the call at once. A fraction is rounded up to a whole number of milliseconds.
 */
export function readProviderTimeout(timeoutMs: number | undefined): number | undefined {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return undefined;
  }
  return Math.min(Math.ceil(timeoutMs), LONGEST_TIMER_MS);
}
