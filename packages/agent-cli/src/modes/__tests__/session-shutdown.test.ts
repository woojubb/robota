import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { leaveSession, serveThenLeave, shutdownSession } from '../session-shutdown.js';

/** A session whose shutdown the test ends, and the timer of its limit, which the test holds. */
function heldShutdown(sessionId = 'session_1') {
  let finish!: () => void;
  let fail!: (error: Error) => void;
  const shutdown = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      }),
  );
  const releaseSessionClaim = vi.fn();
  const cancelTimer = vi.fn();
  let passLimit!: () => void;
  const startTimer = vi.fn((callback: () => void, _delayMs: number) => {
    passLimit = callback;
    return cancelTimer;
  });
  return {
    session: { shutdown, releaseSessionClaim, getStatusSnapshot: () => ({ sessionId }) },
    startTimer,
    cancelTimer,
    finish: () => finish(),
    fail: (error: Error) => fail(error),
    passLimit: () => passLimit(),
  };
}

let written: string[];
beforeEach(() => {
  written = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    written.push(String(chunk));
    return true;
  });
});
afterEach(() => vi.restoreAllMocks());

describe('shutting a session down within its limit', () => {
  it('waits for a shutdown that finishes and says nothing', async () => {
    const held = heldShutdown();
    const done = shutdownSession(held.session, 'carrier closed', 'MCP', held.startTimer);
    expect(held.session.shutdown).toHaveBeenCalledWith({
      reason: 'other',
      message: 'carrier closed',
    });
    expect(held.startTimer).toHaveBeenCalledWith(expect.any(Function), 5000);
    expect(held.session.releaseSessionClaim).not.toHaveBeenCalled();

    held.finish();
    await done;

    expect(written).toEqual([]);
    expect(held.cancelTimer).toHaveBeenCalledOnce();
    expect(held.session.releaseSessionClaim).toHaveBeenCalledOnce();
  });

  it('leaves one that has not finished, names it on stderr and lets its claim go', async () => {
    const held = heldShutdown('session_7');
    const done = shutdownSession(held.session, 'carrier closed', 'ACP', held.startTimer);
    held.passLimit();
    await done;

    expect(written).toEqual([
      'ACP: left session session_7 before its shutdown had finished, after 5 seconds. A hook or ' +
        'turn of it may still be running, and the end of that turn may not be saved.\n',
    ]);
    expect(held.session.releaseSessionClaim).toHaveBeenCalledOnce();
    // Nobody waits for it any more, so how it ends later is nobody's error.
    held.fail(new Error('too late'));
  });

  it('writes one plain line whatever the session is called', async () => {
    const held = heldShutdown('a\u001b[2Jb\nMCP: forged\u202e');
    const done = shutdownSession(held.session, 'carrier closed', 'MCP', held.startTimer);
    held.passLimit();
    await done;

    expect(written).toHaveLength(1);
    expect(written[0]).toMatch(
      /^MCP: left session a \[2Jb MCP: forged before [^\p{Cc}\p{Cf}]+\n$/u,
    );
  });

  it('leaves a session that never got an id', async () => {
    const held = heldShutdown();
    const unnamed = {
      ...held.session,
      getStatusSnapshot: () => {
        throw new Error('not initialized');
      },
    };
    const done = shutdownSession(unnamed, 'carrier closed', 'MCP', held.startTimer);
    held.passLimit();
    await done;

    expect(written[0]).toMatch(/^MCP: left the session before/u);
  });

  it('rejects with the reason of a shutdown that fails', async () => {
    const held = heldShutdown();
    const done = shutdownSession(held.session, 'carrier closed', 'MCP', held.startTimer);
    held.fail(new Error('a command module did not stop'));

    await expect(done).rejects.toThrow('a command module did not stop');
    expect(written).toEqual([]);
    expect(held.cancelTimer).toHaveBeenCalledOnce();
    expect(held.session.releaseSessionClaim).toHaveBeenCalledOnce();
  });
});

describe('leaving a session whatever its shutdown does', () => {
  it('says on stderr, in one plain line, that the shutdown failed', async () => {
    const held = heldShutdown('session_7');
    const done = leaveSession(held.session, 'load failed', 'ACP', held.startTimer);
    held.fail(new Error('module\u001b[31m\nstuck'));

    await expect(done).resolves.toBeUndefined();
    expect(written).toEqual(['ACP: session session_7 did not shut down: module [31m stuck\n']);
    expect(held.session.releaseSessionClaim).toHaveBeenCalledOnce();
  });
});

describe('serving, then leaving', () => {
  /** A run that notes the order of what it does; what `failures` names rejects with that text. */
  function run(
    failures: Readonly<Record<string, string>> = {},
    isClose?: (error: unknown) => boolean,
  ) {
    const did: string[] = [];
    const doing = (name: string) => async (): Promise<void> => {
      did.push(name);
      const failure = failures[name];
      if (failure !== undefined) throw new Error(failure);
    };
    const left = serveThenLeave({
      serve: doing('serve'),
      isClose,
      steps: [
        { run: doing('stop'), failed: 'the carrier did not stop' },
        { run: doing('release'), failed: 'the file was not removed' },
      ],
      session: () => ({
        shutdown: doing('shutdown'),
        getStatusSnapshot: () => ({ sessionId: 'session_7' }),
      }),
      message: 'carrier closed',
      surface: 'MCP',
      startTimer: () => () => undefined,
    });
    return { did, left };
  }
  const everything = ['serve', 'stop', 'release', 'shutdown'];

  it('ends each step in order after a normal close and says nothing', async () => {
    const { did, left } = run();
    await expect(left).resolves.toBeUndefined();
    expect(did).toEqual(everything);
    expect(written).toEqual([]);
  });

  it('gives why it could not serve, and says each later failure', async () => {
    const { did, left } = run({
      serve: 'carrier broke',
      stop: 'still open',
      release: 'denied',
      shutdown: 'a module\u001b[31m\nstuck',
    });
    await expect(left).rejects.toThrow('carrier broke');
    expect(did).toEqual(everything);
    expect(written).toEqual([
      'MCP: the carrier did not stop: still open\n',
      'MCP: the file was not removed: denied\n',
      'MCP: session session_7 did not shut down: a module [31m stuck\n',
    ]);
  });

  it('leaves as after a normal close when only its client went away', async () => {
    const gone = run(
      { serve: 'reader gone' },
      (error) => (error as Error).message === 'reader gone',
    );
    await expect(gone.left).resolves.toBeUndefined();
    expect(gone.did).toEqual(everything);
    expect(written).toEqual([]);

    const { left } = run({ serve: 'reader gone', shutdown: 'a module did not stop' }, () => true);
    await expect(left).rejects.toThrow('a module did not stop');
    expect(written).toEqual([]);
  });

  it('gives the first failure of its leaving after a normal close', async () => {
    const { did, left } = run({ release: 'denied', shutdown: 'a module did not stop' });
    await expect(left).rejects.toThrow('denied');
    expect(did).toEqual(everything);
    expect(written).toEqual(['MCP: session session_7 did not shut down: a module did not stop\n']);
  });

  it('fails when only the session fails to shut down', async () => {
    const { left } = run({ shutdown: 'a module did not stop' });
    await expect(left).rejects.toThrow('a module did not stop');
    expect(written).toEqual([]);
  });
});
