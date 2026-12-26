/**
 * Leaving a session: the one bound on waiting for its shutdown, and what became of it.
 */

import type { TSessionEndReason } from '@robota-sdk/agent-core';
import type { IInteractiveSession } from '@robota-sdk/agent-interface/session';

/** How long whoever leaves a session waits for its shutdown before going on without it. */
export const RUNTIME_SHUTDOWN_TIMEOUT_MS = 5000;

/** What leaving a session needs of it. */
export interface ISessionToLeave extends Pick<IInteractiveSession, 'shutdown'> {
  /** Ends the session's claim on its record now, whatever its shutdown is still doing. Idempotent. */
  releaseSessionClaim?(): void;
}

/**
 * What became of a session its host left: `finished`, its shutdown ended in time; `left`, the bound
 * of `afterMs` ended first, so a hook or turn of it may still be running and the end of that turn may
 * not be saved; `failed`, its shutdown rejected with `error`.
 */
export type TSessionShutdownOutcome =
  | { readonly outcome: 'finished' }
  | { readonly outcome: 'left'; readonly afterMs: number }
  | { readonly outcome: 'failed'; readonly error: unknown };

/** Calls `callback` once `delayMs` have passed; what it returns cancels that. */
export type TSessionShutdownTimer = (callback: () => void, delayMs: number) => () => void;

export interface IShutdownSessionBoundedOptions {
  /** Why the session ends; `other` when absent. */
  readonly reason?: TSessionEndReason;
  /** The clock the bound runs on; the system's when absent. */
  readonly startTimer?: TSessionShutdownTimer;
}

const systemTimer: TSessionShutdownTimer = (callback, delayMs) => {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
};

/**
 * Shut a session down, going on without it after {@link RUNTIME_SHUTDOWN_TIMEOUT_MS} so a wedged
 * subsystem cannot block an exit or a switch. It does not reject when the shutdown fails and writes
 * nothing: the outcome says what happened, and the caller has the place to say it. The caller is done
 * with the session in every case, so the session's claim on its record ends here too, and a shutdown
 * still running cannot overwrite the session that claims the id next.
 */
export async function shutdownSessionBounded(
  session: ISessionToLeave,
  message: string,
  options: IShutdownSessionBoundedOptions = {},
): Promise<TSessionShutdownOutcome> {
  const { reason = 'other', startTimer = systemTimer } = options;
  const ended = async (): Promise<TSessionShutdownOutcome> => {
    try {
      await session.shutdown({ reason, message });
      return { outcome: 'finished' };
    } catch (error) {
      return { outcome: 'failed', error };
    }
  };
  let cancelTimer: (() => void) | undefined;
  try {
    return await Promise.race([
      ended(),
      new Promise<TSessionShutdownOutcome>((resolve) => {
        const afterMs = RUNTIME_SHUTDOWN_TIMEOUT_MS;
        cancelTimer = startTimer(() => resolve({ outcome: 'left', afterMs }), afterMs);
      }),
    ]);
  } finally {
    // A race does not cancel its loser, and a timer still armed would hold the process open for the
    // whole bound after a shutdown that took a moment.
    cancelTimer?.();
    session.releaseSessionClaim?.();
  }
}
