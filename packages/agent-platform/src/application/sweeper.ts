import { systemClock, type TClock } from '../kernel/clock.js';
import type { IRunDispatcher, TDefer, TReportError } from './ports.js';
import type { IRunRecovery } from './services.js';

export interface ISweeper {
  /** Dispatch lost runs again and settle abandoned ones. */
  sweep(): Promise<{ redispatched: number; interrupted: number; expired: number }>;
  /** Sweep unless one ran within the minimum interval; for traffic-driven deployments without a timer. */
  sweepIfDue(): void;
}

export function createSweeper(deps: {
  recovery: IRunRecovery;
  dispatcher: IRunDispatcher;
  clock?: TClock;
  minIntervalMs?: number;
  batch?: number;
  defer?: TDefer;
  report?: TReportError;
}): ISweeper {
  const clock = deps.clock ?? systemClock;
  const minIntervalMs = deps.minIntervalMs ?? 30_000;
  let last = Number.NEGATIVE_INFINITY;
  const sweep = async () => {
    const { redispatch, interrupted, expired } = await deps.recovery.recover(deps.batch ?? 50);
    await Promise.all(
      redispatch.map((ref) =>
        deps.dispatcher.dispatch(ref).catch((error: unknown) => deps.report?.(error, 'dispatch')),
      ),
    );
    return { redispatched: redispatch.length, interrupted, expired };
  };
  return {
    sweep,
    sweepIfDue() {
      const now = clock().getTime();
      if (now - last < minIntervalMs) return;
      last = now;
      const work = sweep().catch((error: unknown) => deps.report?.(error, 'recovery'));
      deps.defer?.(work);
    },
  };
}
