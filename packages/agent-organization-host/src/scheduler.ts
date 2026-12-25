import { performance } from 'node:perf_hooks';

/** Time for deadlines, policy rechecks and pauses. How long a proof is valid is the wall clock `now`. */
export interface IOrganizationScheduler {
  /** Milliseconds that never go back. Not the wall clock other options call `now`. */
  monotonicNow(): number;
  /** Runs `callback` once, `delayMs` from now and never before this returns. The result cancels it. */
  schedule(callback: () => void, delayMs: number): () => void;
}

const timers: IOrganizationScheduler = {
  monotonicNow: () => performance.now(),
  schedule: (callback, delayMs) => {
    const timer = setTimeout(callback, delayMs);
    return () => clearTimeout(timer);
  },
};

/** The composed scheduler, or Node's timers, held so that a later change of the object has no effect. */
export function organizationScheduler(
  value: IOrganizationScheduler = timers,
): IOrganizationScheduler {
  return Object.freeze({
    monotonicNow: value.monotonicNow.bind(value),
    schedule: value.schedule.bind(value),
  });
}
