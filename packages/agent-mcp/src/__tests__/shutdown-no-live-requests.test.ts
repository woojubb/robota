/**
 * After cancellation and after session shutdown the transport's own close is asserted called
 * and no reconnect timer remains armed under the fake clock. Deliberately NOT measured via
 * `getActiveResourcesInfo` — the fake clock's own pending-timer count is the instrument.
 */
import { describe, expect, it } from 'vitest';

import {
  FakeMcpSession,
  FakeSupervisorClock,
  fixtureIdentity,
  fixtureTimeouts,
} from './supervisor-test-helpers.js';
import { MCPConnectionSupervisor, MCPSupervisorError } from '../supervisor/connection.js';

/** One turn of the event loop: whatever needs no further event has happened by the end of it. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('MCPConnectionSupervisor — shutdown leaves no live request', () => {
  it('closes the live session and clears the idle timer, leaving zero pending timers', async () => {
    const clock = new FakeSupervisorClock();
    const identity = fixtureIdentity();
    const session = new FakeMcpSession({ identity });
    const supervisor = new MCPConnectionSupervisor({
      serverId: identity.serverId,
      openSession: async () => session,
      timeouts: fixtureTimeouts(),
      clock,
    });

    await supervisor.ensureConnected();
    expect(clock.pendingCount).toBe(1); // the idle timer, armed while connected

    await supervisor.shutdown();

    expect(session.closeCalls).toBe(1);
    expect(clock.pendingCount).toBe(0);
    expect(supervisor.getState()).toEqual({ kind: 'closed' });
  });

  it.each([
    ['settles only once the idle close in flight has ended', undefined],
    ['shares the failure of the idle close in flight', new Error('the server would not end')],
  ])('%s', async (_case, failure) => {
    const clock = new FakeSupervisorClock();
    const identity = fixtureIdentity();
    let endClose!: () => void;
    const closeMayEnd = new Promise<void>((resolve) => {
      endClose = resolve;
    });
    const session = new FakeMcpSession({
      identity,
      close: async () => {
        await closeMayEnd;
        if (failure) throw failure;
      },
    });
    const supervisor = new MCPConnectionSupervisor({
      serverId: identity.serverId,
      openSession: async () => session,
      timeouts: fixtureTimeouts({ idleMs: 10 }),
      clock,
    });
    await supervisor.ensureConnected();
    clock.advance(10);
    expect(supervisor.getState()).toEqual({ kind: 'idle' });

    let settled = false;
    const outcome = supervisor
      .shutdown()
      .catch((error: unknown) => error)
      .finally(() => {
        settled = true;
      });
    await turn();
    expect(settled).toBe(false);

    endClose();
    expect(await outcome).toBe(failure);
    expect(session.closeCalls).toBe(1);
  });

  it('waits for the reconnect in flight before it reports the idle close that failed', async () => {
    const clock = new FakeSupervisorClock();
    const identity = fixtureIdentity();
    const failure = new Error('the server would not end');
    let failClose!: () => void;
    const idle = new FakeMcpSession({
      identity,
      close: () =>
        new Promise((_resolve, reject) => {
          failClose = () => reject(failure);
        }),
    });
    const late = new FakeMcpSession({ identity });
    let finishOpen!: (session: FakeMcpSession) => void;
    const reopened = new Promise<FakeMcpSession>((resolve) => {
      finishOpen = resolve;
    });
    const opens = [Promise.resolve(idle), reopened];
    const supervisor = new MCPConnectionSupervisor({
      serverId: identity.serverId,
      awaitOpenCleanupOnTimeout: true,
      openSession: () => opens.shift()!,
      timeouts: fixtureTimeouts({ idleMs: 10 }),
      clock,
    });
    await supervisor.ensureConnected();
    clock.advance(10);
    const reconnecting = supervisor.ensureConnected().catch((error: unknown) => error);

    let settled = false;
    const outcome = supervisor
      .shutdown()
      .catch((error: unknown) => error)
      .finally(() => {
        settled = true;
      });
    failClose();
    await turn();
    expect(settled).toBe(false);

    finishOpen(late);
    expect(await outcome).toBe(failure);
    expect(late.closeCalls).toBe(1);
    expect(await reconnecting).toBeInstanceOf(MCPSupervisorError);
  });

  it('is idempotent — a second shutdown() does not close the session again', async () => {
    const identity = fixtureIdentity();
    const session = new FakeMcpSession({ identity });
    const supervisor = new MCPConnectionSupervisor({
      serverId: identity.serverId,
      openSession: async () => session,
      timeouts: fixtureTimeouts(),
    });

    await supervisor.ensureConnected();
    await supervisor.shutdown();
    await supervisor.shutdown();

    expect(session.closeCalls).toBe(1);
  });

  it('cancels an in-flight open attempt and leaves no timer armed', async () => {
    const clock = new FakeSupervisorClock();
    let capturedSignal: AbortSignal | undefined;
    const supervisor = new MCPConnectionSupervisor({
      serverId: 'server-1',
      openSession: (signal) => {
        capturedSignal = signal;
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted by caller')));
        });
      },
      timeouts: fixtureTimeouts(),
      clock,
    });

    const pending = supervisor.ensureConnected().catch((error: unknown) => error);
    expect(supervisor.getState().kind).toBe('connecting');

    await supervisor.shutdown();

    expect(capturedSignal?.aborted).toBe(true);
    expect(supervisor.getState()).toEqual({ kind: 'closed' });
    expect(clock.pendingCount).toBe(0);

    const result = await pending;
    expect(result).toBeInstanceOf(Error);
  });

  it('clears an armed backoff retry timer on shutdown', async () => {
    const clock = new FakeSupervisorClock();
    const supervisor = new MCPConnectionSupervisor({
      serverId: 'server-1',
      openSession: async () => {
        throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
      },
      timeouts: fixtureTimeouts(),
      clock,
    });

    await expect(supervisor.ensureConnected()).rejects.toThrow();
    expect(clock.pendingCount).toBe(1); // the backoff retry timer

    await supervisor.shutdown();

    expect(clock.pendingCount).toBe(0);
    expect(supervisor.getState()).toEqual({ kind: 'closed' });
  });

  it('closes a session that finishes opening after shutdown(), never announcing it as connected', async () => {
    const clock = new FakeSupervisorClock();
    const identity = fixtureIdentity();
    const session = new FakeMcpSession({ identity });

    let resolveOpen: (session: FakeMcpSession) => void = () => {
      throw new Error('resolveOpen called before assignment');
    };
    const opened = new Promise<FakeMcpSession>((resolve) => {
      resolveOpen = resolve;
    });

    const supervisor = new MCPConnectionSupervisor({
      serverId: identity.serverId,
      openSession: () => opened,
      timeouts: fixtureTimeouts(),
      clock,
    });

    const pending = supervisor.ensureConnected();
    expect(supervisor.getState().kind).toBe('connecting');

    await supervisor.shutdown();
    expect(supervisor.getState()).toEqual({ kind: 'closed' });

    resolveOpen(session);

    await expect(pending).rejects.toBeInstanceOf(MCPSupervisorError);
    expect(supervisor.getState()).toEqual({ kind: 'closed' });
    expect(session.closeCalls).toBe(1);
    expect(clock.pendingCount).toBe(0);
  });
});
