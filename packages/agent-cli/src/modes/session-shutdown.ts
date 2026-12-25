import { printable } from '../remote-control/operator-approval.js';
import { writeErrorText } from '../terminal-output/for-person.js';

/** How long a mode waits for a session to shut down before it leaves it. */
const SHUTDOWN_TIMEOUT_MS = 5000;
const REPORTED_MAX_CHARS = 256;

/** Calls `callback` once `delayMs` have passed; what it returns cancels that. */
export type TSessionShutdownTimer = (callback: () => void, delayMs: number) => () => void;

const systemTimer: TSessionShutdownTimer = (callback, delayMs) => {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
};

interface IShutdownSession {
  shutdown(options?: { reason?: string; message?: string }): Promise<void>;
  releaseSessionClaim?(): void;
  getStatusSnapshot?(): { readonly sessionId: string };
}

function reported(text: string): string {
  return printable(text, REPORTED_MAX_CHARS);
}

function nameOf(session: IShutdownSession): string {
  try {
    const id = session.getStatusSnapshot?.().sessionId;
    return id === undefined ? 'the session' : `session ${reported(id)}`;
  } catch {
    // allow-fallback: a session that never initialized has no id yet, and is left all the same
    return 'the session';
  }
}

/**
 * Shut a session down, leaving it if it has not finished in time: what it still runs, such as a slow
 * hook of the user's, is no failure of the run. A line on stderr says so, the only sign that the end
 * of a turn may be missing. A shutdown that fails rejects. In every case the caller is done with the
 * session, so its claim on its record ends here too.
 */
export async function shutdownSession(
  session: IShutdownSession,
  message: string,
  surface: string,
  startTimer: TSessionShutdownTimer = systemTimer,
): Promise<void> {
  let cancelTimer: (() => void) | undefined;
  try {
    const finished = await Promise.race([
      session.shutdown({ reason: 'other', message }).then(() => true),
      new Promise<false>((resolve) => {
        cancelTimer = startTimer(() => resolve(false), SHUTDOWN_TIMEOUT_MS);
      }),
    ]);
    if (!finished) {
      writeErrorText(
        `${surface}: left ${nameOf(session)} before its shutdown had finished, after ` +
          `${SHUTDOWN_TIMEOUT_MS / 1000} seconds. A hook or turn of it may still be running, and the ` +
          'end of that turn may not be saved.\n',
      );
    }
  } finally {
    cancelTimer?.();
    session.releaseSessionClaim?.();
  }
}

/**
 * Shut a session down because of a failure the caller goes on to report. A shutdown that fails as
 * well is said on stderr, so it does not take the place of that reason.
 */
export async function shutdownFailedSession(
  session: IShutdownSession,
  message: string,
  surface: string,
  startTimer?: TSessionShutdownTimer,
): Promise<void> {
  try {
    await shutdownSession(session, message, surface, startTimer);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    writeErrorText(`${surface}: ${nameOf(session)} did not shut down: ${reported(reason)}\n`);
  }
}
