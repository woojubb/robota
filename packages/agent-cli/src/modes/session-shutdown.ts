import { shutdownSessionBounded } from '@robota-sdk/agent-framework';
import type { ISessionToLeave, TSessionShutdownTimer } from '@robota-sdk/agent-framework';

import type { IAcpTransport } from '@robota-sdk/agent-transport/acp';
import type { IMcpTransport } from '@robota-sdk/agent-transport/mcp';

import { printable } from '../remote-control/operator-approval.js';
import { writeErrorText } from '../terminal-output/for-person.js';

const REPORTED_MAX_CHARS = 256;

interface IShutdownSession extends ISessionToLeave {
  getStatusSnapshot?(): { readonly sessionId: string };
}

/** `text` as a line on stderr quotes it. */
export function reported(text: string): string {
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
  startTimer?: TSessionShutdownTimer,
): Promise<void> {
  const result = await shutdownSessionBounded(session, message, { startTimer });
  if (result.outcome === 'failed') throw result.error;
  if (result.outcome === 'left') {
    writeErrorText(
      `${surface}: left ${nameOf(session)} before its shutdown had finished, after ` +
        `${result.afterMs / 1000} seconds. A hook or turn of it may still be running, and the ` +
        'end of that turn may not be saved.\n',
    );
  }
}

function sayFailed(surface: string, what: string, error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  writeErrorText(`${surface}: ${what}: ${reported(reason)}\n`);
}

/**
 * Shut down a session the caller is leaving and go on whatever becomes of that. A shutdown that
 * fails is said on stderr instead of rejecting.
 */
export async function leaveSession(
  session: IShutdownSession,
  message: string,
  surface: string,
  startTimer?: TSessionShutdownTimer,
): Promise<void> {
  try {
    await shutdownSession(session, message, surface, startTimer);
  } catch (error) {
    sayFailed(surface, `${nameOf(session)} did not shut down`, error);
  }
}

/** One thing a server mode ends, once it no longer serves, before it shuts its session down. */
export interface ILeavingStep {
  readonly run: () => Promise<void>;
  /** What a failure of it is, as the line on stderr says it: `the carrier did not stop`. */
  readonly failed: string;
}

export interface IServedRun {
  /** Resolves when the carrier has closed or a signal ended it; rejects with why it could not serve. */
  readonly serve: (stopped: Promise<void>) => Promise<void>;
  /** Whether what `serve` rejected with is only its client going away, which is a close like any other. */
  readonly isClose?: (error: unknown) => boolean;
  /** Run in this order after `serve`, each one whatever happened before it. */
  readonly steps: readonly ILeavingStep[];
  /** The session the mode serves by then, shut down last. */
  readonly session: () => IShutdownSession;
  /** Why the session is shut down, as its hooks read it. */
  readonly message: string;
  readonly surface: string;
  readonly startTimer?: TSessionShutdownTimer;
}

/** A peer close or signal must reach teardown even while a stdio carrier is starting. */
export async function serveStdio(
  transport: Pick<IAcpTransport | IMcpTransport, 'start' | 'waitForClose'>,
  stopped: Promise<void>,
): Promise<void> {
  const started = transport.start();
  const closed = Promise.race([transport.waitForClose(), stopped]);
  await Promise.race([started, closed]);
  await closed;
}

/**
 * Serve, then end everything the mode started. The first failure is the reason the run gives: what
 * fails after it is said on stderr and never takes its place.
 */
export async function serveThenLeave(run: IServedRun): Promise<void> {
  let first: { readonly error: unknown } | undefined;
  let onStop: (() => void) | undefined;
  const stopped = new Promise<void>((resolve) => {
    onStop = resolve;
  });
  const signal = (): void => onStop?.();
  process.once('SIGINT', signal);
  process.once('SIGTERM', signal);
  try {
    await run.serve(stopped);
  } catch (error) {
    if (run.isClose?.(error) !== true) first = { error };
  } finally {
    process.off('SIGINT', signal);
    process.off('SIGTERM', signal);
  }
  const attempt = async (work: () => Promise<void>, failed: () => string): Promise<void> => {
    try {
      await work();
    } catch (error) {
      if (first === undefined) first = { error };
      else sayFailed(run.surface, failed(), error);
    }
  };
  for (const step of run.steps) await attempt(step.run, () => step.failed);
  const session = run.session();
  await attempt(
    () => shutdownSession(session, run.message, run.surface, run.startTimer),
    () => `${nameOf(session)} did not shut down`,
  );
  if (first !== undefined) throw first.error;
}
