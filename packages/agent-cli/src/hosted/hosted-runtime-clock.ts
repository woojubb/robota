import type { IHostedRuntimeClock } from './hosted-runtime-types.js';

/** Looks the global timers up at each call, so a test that fakes them reaches this clock too. */
export const systemClock: IHostedRuntimeClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (timer) => clearTimeout(timer),
};

/** A signal that aborts once `ms` have passed on `clock`. Clear it when the bounded work settles. */
export function deadlineSignal(
  clock: IHostedRuntimeClock,
  ms: number,
): { readonly signal: AbortSignal; clear(): void } {
  const controller = new AbortController();
  const timer = clock.setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, clear: () => clock.clearTimeout(timer) };
}
