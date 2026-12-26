/** Limits no timer can hold: each would end a wait at once, or make the timer itself throw. */
export const UNHELD_LIMITS = [0, -1, 1.5, NaN, Infinity, 2 ** 31] as const;

/** What a caller is told of such a limit: which option it is, and what it was given. */
export function refusalOf(option: string, ms: number): string {
  return `Configuration Error: ${option} must be a whole number of milliseconds from 1 to 2147483647; received ${ms}`;
}
