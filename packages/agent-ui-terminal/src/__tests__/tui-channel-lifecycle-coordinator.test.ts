import { RUNTIME_SHUTDOWN_TIMEOUT_MS } from '@robota-sdk/agent-framework';
import { withHoldReadClaim } from '@robota-sdk/agent-interface/session/testing';
import { describe, expect, it, vi } from 'vitest';

import { TuiChannelLifecycleCoordinator } from '../tui-channel-lifecycle-coordinator.js';

import type { TSessionShutdownTimer } from '@robota-sdk/agent-framework';

function operations() {
  return {
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    beginShutdown: vi.fn(),
    session: { shutdown: vi.fn(async () => {}), releaseSessionClaim: vi.fn() },
  };
}

/** A clock the test moves: the limit ends when `expire` says so. */
function heldTimer(): { startTimer: TSessionShutdownTimer; expire: () => void } {
  let expire: (() => void) | undefined;
  return {
    startTimer: (callback) => {
      expire = callback;
      return () => undefined;
    },
    expire: () => {
      if (expire === undefined) throw new Error('no limit was started');
      expire();
    },
  };
}

describe('TuiChannelLifecycleCoordinator', () => {
  it('starts and stops idempotently, including one discard shutdown', async () => {
    const ops = operations();
    const lifecycle = new TuiChannelLifecycleCoordinator(ops);
    await lifecycle.start();
    expect(lifecycle.isActiveForPeerStatus).toBe(true);
    await lifecycle.start();
    await lifecycle.stop();
    expect(lifecycle.isActiveForPeerStatus).toBe(false);
    await lifecycle.stop();

    expect(ops.start).toHaveBeenCalledTimes(1);
    expect(ops.stop).toHaveBeenCalledTimes(1);
    expect(ops.session.shutdown).toHaveBeenCalledTimes(1);
    expect(ops.session.shutdown).toHaveBeenCalledWith({
      reason: 'other',
      message: 'channel stopped',
    });
  });

  it('does not repeat a graceful shutdown when stop follows it', async () => {
    const ops = operations();
    const lifecycle = new TuiChannelLifecycleCoordinator(ops);
    await lifecycle.shutdown({ reason: 'prompt_input_exit' });
    await lifecycle.shutdown({ reason: 'other' });
    await lifecycle.stop();

    expect(lifecycle.isShuttingDown).toBe(true);
    expect(ops.beginShutdown).toHaveBeenCalledTimes(1);
    expect(ops.session.shutdown).toHaveBeenCalledTimes(1);
  });

  it('allows a failed start to be retried', async () => {
    const ops = operations();
    ops.start.mockRejectedValueOnce(new Error('transport start failed'));
    const lifecycle = new TuiChannelLifecycleCoordinator(ops);

    await expect(lifecycle.start()).rejects.toThrow('transport start failed');
    expect(lifecycle.isActiveForPeerStatus).toBe(false);
    await lifecycle.start();
    await lifecycle.start();

    expect(ops.start).toHaveBeenCalledTimes(2);
  });

  it('invalidates peer activity before a failing stop settles', async () => {
    const ops = operations();
    ops.stop.mockRejectedValueOnce(new Error('teardown failed'));
    const lifecycle = new TuiChannelLifecycleCoordinator(ops);
    await lifecycle.start();
    expect(lifecycle.isActiveForPeerStatus).toBe(true);
    const stopping = lifecycle.stop();
    expect(lifecycle.isActiveForPeerStatus).toBe(false);
    await expect(stopping).rejects.toThrow('teardown failed');
    expect(lifecycle.isActiveForPeerStatus).toBe(false);
  });

  it('shares one in-flight start across concurrent callers', async () => {
    const ops = operations();
    let release: (() => void) | undefined;
    ops.start.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));
    const lifecycle = new TuiChannelLifecycleCoordinator(ops);

    const first = lifecycle.start();
    const second = lifecycle.start();
    expect(ops.start).toHaveBeenCalledTimes(1);
    release?.();
    await Promise.all([first, second]);
  });

  it('waits for an in-flight start before tearing the channel down', async () => {
    const ops = operations();
    let release: (() => void) | undefined;
    ops.start.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));
    const lifecycle = new TuiChannelLifecycleCoordinator(ops);

    const start = lifecycle.start();
    const stop = lifecycle.stop();
    await Promise.resolve();
    expect(ops.stop).not.toHaveBeenCalled();

    release?.();
    await Promise.all([start, stop]);
    expect(ops.start.mock.invocationCallOrder[0]).toBeLessThan(
      ops.stop.mock.invocationCallOrder[0]!,
    );
  });

  it('surfaces an in-flight start failure after teardown completes', async () => {
    const ops = operations();
    let rejectStart: ((error: Error) => void) | undefined;
    ops.start.mockImplementationOnce(
      () => new Promise<void>((_resolve, reject) => (rejectStart = reject)),
    );
    const lifecycle = new TuiChannelLifecycleCoordinator(ops);

    const start = lifecycle.start();
    const stop = lifecycle.stop();
    rejectStart?.(new Error('transport start failed'));

    await expect(start).rejects.toThrow('transport start failed');
    await expect(stop).rejects.toThrow('transport start failed');
    expect(ops.stop).toHaveBeenCalledTimes(1);
    await lifecycle.stop();
    expect(ops.stop).toHaveBeenCalledTimes(1);
  });

  it('preserves concurrent start and teardown errors and keeps teardown retryable', async () => {
    const ops = operations();
    let rejectStart: ((error: Error) => void) | undefined;
    ops.start.mockImplementationOnce(
      () => new Promise<void>((_resolve, reject) => (rejectStart = reject)),
    );
    ops.stop.mockRejectedValueOnce(new Error('transport stop failed'));
    const lifecycle = new TuiChannelLifecycleCoordinator(ops);

    const start = lifecycle.start();
    const stop = lifecycle.stop();
    rejectStart?.(new Error('transport start failed'));
    await expect(start).rejects.toThrow('transport start failed');
    const failure = await stop.catch((error: Error) => error);

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([
      expect.objectContaining({ message: 'transport start failed' }),
      expect.objectContaining({ message: 'transport stop failed' }),
    ]);

    await lifecycle.stop();
    expect(ops.stop).toHaveBeenCalledTimes(2);
  });

  it('shares session shutdown while failed transport cleanup remains retryable', async () => {
    const ops = operations();
    ops.stop.mockRejectedValueOnce(new Error('transport stop failed'));
    const lifecycle = new TuiChannelLifecycleCoordinator(ops);

    await expect(lifecycle.stop()).rejects.toThrow('transport stop failed');
    expect(ops.session.shutdown).toHaveBeenCalledTimes(1);

    await lifecycle.stop();
    expect(ops.stop).toHaveBeenCalledTimes(2);
    expect(ops.session.shutdown).toHaveBeenCalledTimes(1);
  });

  it('refuses to restart after a failed teardown', async () => {
    const ops = operations();
    ops.stop.mockRejectedValueOnce(new Error('transport stop failed'));
    const lifecycle = new TuiChannelLifecycleCoordinator(ops);

    await lifecycle.start();
    await expect(lifecycle.stop()).rejects.toThrow('transport stop failed');
    await expect(lifecycle.start()).rejects.toThrow(
      'Cannot start a channel after teardown has begun.',
    );

    expect(ops.start).toHaveBeenCalledTimes(1);
  });

  it('refuses to start after graceful shutdown has begun', async () => {
    const ops = operations();
    const lifecycle = new TuiChannelLifecycleCoordinator(ops);

    await lifecycle.shutdown();
    await expect(lifecycle.start()).rejects.toThrow(
      'Cannot start a channel after teardown has begun.',
    );

    expect(ops.start).not.toHaveBeenCalled();
  });

  it('serializes graceful shutdown after start and shares its completion', async () => {
    const ops = operations();
    let releaseStart: (() => void) | undefined;
    let releaseShutdown: (() => void) | undefined;
    ops.start.mockImplementationOnce(
      () => new Promise<void>((resolve) => (releaseStart = resolve)),
    );
    ops.session.shutdown.mockImplementationOnce(
      () => new Promise<void>((resolve) => (releaseShutdown = resolve)),
    );
    const lifecycle = new TuiChannelLifecycleCoordinator(ops);

    const start = lifecycle.start();
    const firstShutdown = lifecycle.shutdown();
    const secondShutdown = lifecycle.shutdown();
    await Promise.resolve();
    expect(ops.session.shutdown).not.toHaveBeenCalled();

    releaseStart?.();
    await start;
    await Promise.resolve();
    expect(ops.session.shutdown).toHaveBeenCalledTimes(1);

    let secondSettled = false;
    void secondShutdown.then(() => (secondSettled = true));
    await Promise.resolve();
    expect(secondSettled).toBe(false);

    releaseShutdown?.();
    await Promise.all([firstShutdown, secondShutdown]);
  });

  it('does not finish stop before an in-flight graceful shutdown', async () => {
    const ops = operations();
    let releaseShutdown: (() => void) | undefined;
    ops.session.shutdown.mockImplementationOnce(
      () => new Promise<void>((resolve) => (releaseShutdown = resolve)),
    );
    const lifecycle = new TuiChannelLifecycleCoordinator(ops);
    await lifecycle.start();

    const shutdown = lifecycle.shutdown();
    let stopSettled = false;
    const stop = lifecycle.stop().then(() => (stopSettled = true));
    await Promise.resolve();
    await Promise.resolve();
    expect(stopSettled).toBe(false);

    releaseShutdown?.();
    await Promise.all([shutdown, stop]);
  });

  it('does not finish graceful shutdown before an in-flight stop', async () => {
    const ops = operations();
    let releaseStop: (() => void) | undefined;
    ops.stop.mockImplementationOnce(() => new Promise<void>((resolve) => (releaseStop = resolve)));
    const lifecycle = new TuiChannelLifecycleCoordinator(ops);
    await lifecycle.start();

    const stop = lifecycle.stop();
    await Promise.resolve();
    const shutdown = lifecycle.shutdown();
    let shutdownSettled = false;
    void shutdown.then(() => (shutdownSettled = true));
    await Promise.resolve();
    await Promise.resolve();
    expect(shutdownSettled).toBe(false);
    expect(ops.session.shutdown).not.toHaveBeenCalled();

    releaseStop?.();
    await Promise.all([stop, shutdown]);
    expect(ops.session.shutdown).toHaveBeenCalledTimes(1);
  });

  it('lets the session’s claim go when its shutdown outlasts the bound, so the id can be claimed again', async () => {
    const store = withHoldReadClaim({
      load: () => ({ status: 'missing' as const }),
      list: () => [],
      save: () => undefined,
      delete: () => undefined,
    });
    const claim = store.claim('session_wedged');
    const ops = operations();
    // A session whose shutdown never settles still holds its record's claim.
    ops.session.shutdown.mockImplementation(() => new Promise<void>(() => undefined));
    ops.session.releaseSessionClaim.mockImplementation(() => claim.release());
    const limit = heldTimer();
    const lifecycle = new TuiChannelLifecycleCoordinator(ops, limit.startTimer);

    const leaving = lifecycle.shutdown({ reason: 'prompt_input_exit' });
    limit.expire();
    await leaving;

    expect(ops.session.releaseSessionClaim).toHaveBeenCalledTimes(1);
    expect(store.hasWriter('session_wedged')).toBe(false);
    expect(() => store.claim('session_wedged').release()).not.toThrow();
  });

  it('lets the claim go after a shutdown that settles in time, too', async () => {
    const ops = operations();
    const lifecycle = new TuiChannelLifecycleCoordinator(ops);

    await lifecycle.stop();

    expect(ops.session.shutdown).toHaveBeenCalledTimes(1);
    expect(ops.session.releaseSessionClaim).toHaveBeenCalledTimes(1);
  });

  it('stop() answers with what became of a session an earlier shutdown() left', async () => {
    const ops = operations();
    ops.session.shutdown.mockImplementation(() => new Promise<void>(() => undefined));
    const limit = heldTimer();
    const lifecycle = new TuiChannelLifecycleCoordinator(ops, limit.startTimer);

    const leaving = lifecycle.shutdown();
    limit.expire();
    await leaving;

    const left = { outcome: 'left', afterMs: RUNTIME_SHUTDOWN_TIMEOUT_MS };
    await expect(lifecycle.stop()).resolves.toEqual(left);
    await expect(lifecycle.stop()).resolves.toEqual(left);
  });

  it('stop() answers with the reason the shutdown of its session failed, and is stopped all the same', async () => {
    const ops = operations();
    const error = new Error('a module would not end');
    ops.session.shutdown.mockRejectedValueOnce(error);
    const lifecycle = new TuiChannelLifecycleCoordinator(ops);

    await expect(lifecycle.stop()).resolves.toEqual({ outcome: 'failed', error });
    expect(ops.session.releaseSessionClaim).toHaveBeenCalledTimes(1);
  });
});
