import { requireTimerLimit } from './timer-limit';

import type { TTimerId } from './timer-types';
import type { ILogger } from './logger';

interface IPeriodicTaskOptions {
  name: string;
  /** A whole number of milliseconds from 1 to 2147483647. */
  intervalMs: number;
}

/**
 * Start a periodic async task with consistent error logging.
 * SSOT helper to avoid duplicating setInterval(async () => ...) patterns.
 */
export function startPeriodicTask(
  logger: ILogger,
  options: IPeriodicTaskOptions,
  task: () => Promise<void>,
): TTimerId {
  const intervalMs = requireTimerLimit(`intervalMs of ${options.name}`, options.intervalMs);
  const timer: TTimerId = setInterval(() => {
    void (async () => {
      try {
        await task();
      } catch (error) {
        logger.error('Periodic task failed', {
          task: options.name,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
  }, intervalMs);

  return timer;
}

export function stopPeriodicTask(timer: TTimerId | undefined): void {
  if (!timer) return;
  clearInterval(timer);
}
