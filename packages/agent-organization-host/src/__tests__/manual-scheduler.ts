import type { IOrganizationScheduler } from '../index.js';

/** A scheduler whose time only the test moves. */
export function manualScheduler() {
  let now = 0;
  const pending = new Set<{ at: number; delayMs: number; callback: () => void }>();
  const awaited = new Set<{ delayMs: number; resolve: () => void }>();
  return {
    monotonicNow: () => now,
    schedule(callback, delayMs) {
      const timer = { at: now + delayMs, delayMs, callback };
      pending.add(timer);
      for (const waiter of awaited) if (waiter.delayMs === delayMs) waiter.resolve();
      return () => {
        pending.delete(timer);
      };
    },
    /** Moves the clock and runs, in order, what falls due on the way. */
    advance(ms: number): void {
      const end = now + ms;
      for (;;) {
        const [next] = [...pending].filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at);
        if (next === undefined) break;
        pending.delete(next);
        now = Math.max(now, next.at);
        next.callback();
      }
      now = end;
    },
    /** Moves the clock while no timer can run, as a blocked event loop does. */
    stall(ms: number): void {
      now += ms;
    },
    /** Settles once something waits for exactly this long. */
    scheduled(delayMs: number): Promise<void> {
      if ([...pending].some((timer) => timer.delayMs === delayMs)) return Promise.resolve();
      return new Promise((resolve) => {
        const waiter = {
          delayMs,
          resolve: () => {
            awaited.delete(waiter);
            resolve();
          },
        };
        awaited.add(waiter);
      });
    },
  } satisfies IOrganizationScheduler & Record<string, unknown>;
}
