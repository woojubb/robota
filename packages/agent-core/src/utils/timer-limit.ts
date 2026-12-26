import { ConfigurationError } from './errors.js';

/** The longest delay a timer holds, in milliseconds: about 24 days. A longer one fires at once. */
export const LONGEST_TIMER_MS = 2 ** 31 - 1;

/**
 * The one decision on which limit may be handed to a timer: a whole number of milliseconds from 1 to
 * {@link LONGEST_TIMER_MS}. Returns `ms` unchanged, or throws a `ConfigurationError` that names
 * `option`, the name its caller knows the limit by.
 *
 * Outside that range a timer does not do what the number says: zero, a negative number, `NaN`,
 * `Infinity` and a number above the longest all fire at once, and `AbortSignal.timeout` throws on a
 * fraction or takes it, by runtime. The value is refused and never brought into range, so that a
 * caller hears of it instead of getting a limit nobody asked for.
 *
 * An option for which zero has a meaning of its own, such as "no limit", handles zero before it asks.
 */
export function requireTimerLimit(option: string, ms: number): number {
  if (!Number.isInteger(ms) || ms < 1 || ms > LONGEST_TIMER_MS) {
    throw new ConfigurationError(
      `${option} must be a whole number of milliseconds from 1 to ${LONGEST_TIMER_MS}; received ${ms}`,
    );
  }
  return ms;
}
