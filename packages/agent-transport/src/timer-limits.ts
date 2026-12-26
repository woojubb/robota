import { requireTimerLimit } from '@robota-sdk/agent-core';

/**
 * Checks the limits a caller may leave out, each under the name the caller knows it by: throws for the
 * first one given that no timer can hold. It runs where the options are taken, before anything is
 * started for them, so a refused limit leaves nothing behind.
 */
export function requireTimerLimits(limits: Readonly<Record<string, number | undefined>>): void {
  for (const [option, ms] of Object.entries(limits)) {
    if (ms !== undefined) requireTimerLimit(option, ms);
  }
}

/**
 * The same for a wait before something is done, where zero means that it is done without waiting.
 */
export function requireTimerDelays(delays: Readonly<Record<string, number | undefined>>): void {
  for (const [option, ms] of Object.entries(delays)) {
    if (ms !== undefined && ms !== 0) requireTimerLimit(option, ms);
  }
}
