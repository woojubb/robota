/**
 * Leaving a session: one bound on its shutdown, an outcome for the caller to say, and a claim on the
 * record that ends whichever way it went.
 */

import { describe, expect, it, vi } from 'vitest';

import { RUNTIME_SHUTDOWN_TIMEOUT_MS, shutdownSessionBounded } from '../session-shutdown.js';

import type { ISessionToLeave } from '../session-shutdown.js';

/** A clock the test moves: the bound ends when `expire` says so. */
function heldTimer() {
  const cancel = vi.fn();
  let expire: () => void = () => {
    throw new Error('no bound was started');
  };
  const startTimer = vi.fn((callback: () => void, _delayMs: number) => {
    expire = callback;
    return cancel;
  });
  return { startTimer, cancel, expire: () => expire() };
}

function sessionToLeave(shutdown: ISessionToLeave['shutdown']) {
  return { shutdown: vi.fn(shutdown), releaseSessionClaim: vi.fn() };
}

describe('shutdownSessionBounded', () => {
  it('answers finished for a shutdown that ends in time, and cancels the bound', async () => {
    const timer = heldTimer();
    const session = sessionToLeave(async () => undefined);

    await expect(shutdownSessionBounded(session, 'bye', timer)).resolves.toEqual({
      outcome: 'finished',
    });

    expect(session.shutdown.mock.calls).toEqual([[{ reason: 'other', message: 'bye' }]]);
    expect(timer.startTimer).toHaveBeenCalledWith(
      expect.any(Function),
      RUNTIME_SHUTDOWN_TIMEOUT_MS,
    );
    expect(timer.cancel).toHaveBeenCalledOnce();
    expect(session.releaseSessionClaim).toHaveBeenCalledOnce();
  });

  it('answers left once the bound ends, and lets the claim go only then', async () => {
    const timer = heldTimer();
    let fail: (error: Error) => void = () => undefined;
    const session = sessionToLeave(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );

    const leaving = shutdownSessionBounded(session, 'bye', timer);
    expect(session.releaseSessionClaim).not.toHaveBeenCalled();
    timer.expire();

    await expect(leaving).resolves.toEqual({
      outcome: 'left',
      afterMs: RUNTIME_SHUTDOWN_TIMEOUT_MS,
    });
    expect(session.releaseSessionClaim).toHaveBeenCalledOnce();
    // What it ends with later is nobody's: an unhandled rejection here would fail the run.
    fail(new Error('too late'));
  });

  it.each([
    ['rejects', (error: Error) => Promise.reject(error)],
    [
      'throws',
      (error: Error) => {
        throw error;
      },
    ],
  ])('answers failed with the reason when the shutdown %s', async (_how, end) => {
    const timer = heldTimer();
    const error = new Error('a module would not end');
    const session = sessionToLeave(() => end(error));

    await expect(shutdownSessionBounded(session, 'bye', timer)).resolves.toEqual({
      outcome: 'failed',
      error,
    });

    expect(timer.cancel).toHaveBeenCalledOnce();
    expect(session.releaseSessionClaim).toHaveBeenCalledOnce();
  });

  it('passes on the reason its caller has for ending the session', async () => {
    const session = sessionToLeave(async () => undefined);

    await shutdownSessionBounded(session, 'bye', { reason: 'prompt_input_exit' });

    expect(session.shutdown).toHaveBeenCalledWith({ reason: 'prompt_input_exit', message: 'bye' });
  });
});
