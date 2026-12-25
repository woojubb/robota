/**
 * Startup, per-call, global-default and idle timeouts are four distinct typed settings, each
 * independently configurable, and a value set for one does not change another.
 *
 * `toolCallMs` is a fifth distinct typed setting — the budget of one
 * `callTool` request. Setting it changes only the `callTool` request budget; setting any of the other
 * four never changes it. `callTool` passes `toolCallMs` to the SDK request where `discover`/`refresh`
 * keep passing `perCallMs`.
 *
 * Decision recorded for this test file (no contract text pins it down further): `perCallMs` is
 * forwarded verbatim as the per-request budget on every `discover` request; `globalDefaultMs`
 * is the DEFAULT overall abort budget applied by the supervisor only when the caller passes no
 * `signal` of their own to `discover`/`refresh`/`callTool` — a caller-supplied signal means the caller
 * owns cancellation and the default is not layered on top of it.
 */
import { describe, expect, it } from 'vitest';

import {
  FakeMcpSession,
  FakeSupervisorClock,
  fixtureIdentity,
  fixtureTimeouts,
} from './supervisor-test-helpers.js';
import { MCPConnectionSupervisor } from '../supervisor/connection.js';

describe('MCPConnectionSupervisor — five distinct timeouts', () => {
  it('setting one timeout field leaves the others at their configured values', () => {
    const base = fixtureTimeouts();
    const onlyIdleChanged = { ...base, idleMs: 1 };

    expect(onlyIdleChanged.startupMs).toBe(base.startupMs);
    expect(onlyIdleChanged.perCallMs).toBe(base.perCallMs);
    expect(onlyIdleChanged.globalDefaultMs).toBe(base.globalDefaultMs);
    expect(onlyIdleChanged.toolCallMs).toBe(base.toolCallMs);
    expect(onlyIdleChanged.idleMs).toBe(1);
  });

  it('startupMs bounds the open call, independent of the other three', async () => {
    const clock = new FakeSupervisorClock();
    const supervisor = new MCPConnectionSupervisor({
      serverId: 'server-1',
      openSession: () => new Promise<never>(() => undefined), // never resolves
      timeouts: {
        startupMs: 50,
        perCallMs: 9_999,
        globalDefaultMs: 9_999,
        idleMs: 9_999,
        toolCallMs: 9_999,
      },
      clock,
    });

    const pending = supervisor.ensureConnected().catch((error: unknown) => error);

    clock.advance(49);
    expect(clock.pendingCount).toBe(1); // the startup budget is still running
    expect(supervisor.getState().kind).toBe('connecting');

    clock.advance(1);
    const result = await pending;
    expect(result).toBeInstanceOf(Error);
    expect(supervisor.getState().kind).toBe('failed');
  });

  it.each([undefined, 'the server would not end'])(
    'closes a session that opens after its start timed out (close failure: %s)',
    async (closeFailure) => {
      const clock = new FakeSupervisorClock();
      const session = new FakeMcpSession({
        identity: fixtureIdentity(),
        close: async () => {
          if (closeFailure) throw new Error(closeFailure);
        },
      });
      let open!: (session: FakeMcpSession) => void;
      const supervisor = new MCPConnectionSupervisor({
        serverId: 'server-1',
        openSession: () =>
          new Promise((resolve) => {
            open = resolve;
          }),
        timeouts: fixtureTimeouts({ startupMs: 50 }),
        clock,
      });
      const pending = supervisor.ensureConnected().catch((error: unknown) => error);
      clock.advance(50);
      expect(await pending).toMatchObject({ message: 'operation timed out after 50ms' });

      open(session);
      // One turn of the event loop: the arrival needs no further event to be answered.
      await new Promise((resolve) => setImmediate(resolve));
      expect(session.closeCalls).toBe(1);
      expect(supervisor.lastCloseFailure?.message).toBe(closeFailure);
      expect(supervisor.getState().kind).toBe('failed');
    },
  );

  it('perCallMs is forwarded verbatim to each list/call request, independent of the other three', async () => {
    const identity = fixtureIdentity();
    const session = new FakeMcpSession({ identity });
    const supervisor = new MCPConnectionSupervisor({
      serverId: identity.serverId,
      openSession: async () => session,
      timeouts: {
        startupMs: 1_111,
        perCallMs: 42,
        globalDefaultMs: 2_222,
        idleMs: 3_333,
        toolCallMs: 42,
      },
    });

    await supervisor.ensureConnected();
    await supervisor.discover();
    expect(session.discoverCalls[0]?.perRequestTimeoutMs).toBe(42);

    await supervisor.callTool('noop', {});
    expect(session.callToolCalls[0]?.timeoutMs).toBe(42);
  });

  it('toolCallMs bounds only the callTool request budget, independent of the other four', async () => {
    const identity = fixtureIdentity();
    const session = new FakeMcpSession({ identity });
    const supervisor = new MCPConnectionSupervisor({
      serverId: identity.serverId,
      openSession: async () => session,
      timeouts: {
        startupMs: 1_111,
        perCallMs: 42,
        globalDefaultMs: 2_222,
        idleMs: 3_333,
        toolCallMs: 77,
      },
    });

    await supervisor.ensureConnected();

    // discover/refresh keep using perCallMs; toolCallMs never reaches them.
    await supervisor.discover();
    expect(session.discoverCalls[0]?.perRequestTimeoutMs).toBe(42);

    // callTool uses toolCallMs, not perCallMs.
    await supervisor.callTool('noop', {});
    expect(session.callToolCalls[0]?.timeoutMs).toBe(77);

    // Changing any of the other four leaves the value callTool receives at toolCallMs.
    const otherSupervisor = new MCPConnectionSupervisor({
      serverId: identity.serverId,
      openSession: async () => session,
      timeouts: {
        startupMs: 9_999,
        perCallMs: 9_999,
        globalDefaultMs: 9_999,
        idleMs: 9_999,
        toolCallMs: 77,
      },
    });
    await otherSupervisor.ensureConnected();
    await otherSupervisor.callTool('noop', {});
    expect(session.callToolCalls[1]?.timeoutMs).toBe(77);
  });

  it('callTool uses toolCallMs, not perCallMs, when they differ', async () => {
    const identity = fixtureIdentity();
    const session = new FakeMcpSession({ identity });
    const supervisor = new MCPConnectionSupervisor({
      serverId: identity.serverId,
      openSession: async () => session,
      timeouts: fixtureTimeouts({ perCallMs: 111, toolCallMs: 222 }),
    });

    await supervisor.ensureConnected();
    await supervisor.callTool('noop', {});

    expect(session.callToolCalls[0]?.timeoutMs).toBe(222);
    expect(session.callToolCalls[0]?.timeoutMs).not.toBe(111);
  });

  it('globalDefaultMs bounds a call only when the caller supplies no signal', async () => {
    const clock = new FakeSupervisorClock();
    const identity = fixtureIdentity();
    const answer = { content: [], isError: false };
    const session = new FakeMcpSession({
      identity,
      callTool: async () => {
        clock.advance(10_000); // the server answers far past globalDefaultMs
        return answer;
      },
    });
    const supervisor = new MCPConnectionSupervisor({
      serverId: identity.serverId,
      openSession: async () => session,
      timeouts: {
        startupMs: 9_999,
        perCallMs: 9_999,
        globalDefaultMs: 75,
        idleMs: 99_999,
        toolCallMs: 9_999,
      },
      clock,
    });
    await supervisor.ensureConnected();

    await expect(supervisor.callTool('slow', {})).rejects.toThrow('timed out after 75ms');

    // With an explicit signal, the caller owns cancellation: the default budget is not layered on.
    await expect(
      supervisor.callTool('slow', {}, { signal: new AbortController().signal }),
    ).resolves.toEqual(answer);
  });

  it('idleMs closes the session after inactivity and returns to idle, independent of the other three', async () => {
    const clock = new FakeSupervisorClock();
    const identity = fixtureIdentity();
    const session = new FakeMcpSession({ identity });
    const supervisor = new MCPConnectionSupervisor({
      serverId: identity.serverId,
      openSession: async () => session,
      timeouts: {
        startupMs: 9_999,
        perCallMs: 9_999,
        globalDefaultMs: 9_999,
        idleMs: 30,
        toolCallMs: 9_999,
      },
      clock,
    });

    await supervisor.ensureConnected();
    expect(supervisor.getState().kind).toBe('connected');

    clock.advance(29);
    expect(supervisor.getState().kind).toBe('connected');

    clock.advance(1);
    await supervisor.whenBackgroundSettled();
    expect(supervisor.getState().kind).toBe('idle');
    expect(session.closeCalls).toBe(1);
  });

  it('records a close failure without an unhandled rejection when the idle-timeout close rejects', async () => {
    const clock = new FakeSupervisorClock();
    const identity = fixtureIdentity();
    const closeError = new Error('close failed');
    const session = new FakeMcpSession({
      identity,
      close: async () => {
        throw closeError;
      },
    });
    const supervisor = new MCPConnectionSupervisor({
      serverId: identity.serverId,
      openSession: async () => session,
      timeouts: {
        startupMs: 9_999,
        perCallMs: 9_999,
        globalDefaultMs: 9_999,
        idleMs: 30,
        toolCallMs: 9_999,
      },
      clock,
    });

    await supervisor.ensureConnected();
    expect(supervisor.lastCloseFailure).toBeUndefined();

    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown): void => {
      unhandledRejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);
    try {
      clock.advance(30);
      await supervisor.whenBackgroundSettled();
      // Node reports an unhandled rejection only once the microtask queue has drained.
      await new Promise<void>((resolve) => setImmediate(resolve));
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }

    expect(unhandledRejections).toEqual([]);
    expect(supervisor.getState().kind).toBe('idle');
    expect(supervisor.lastCloseFailure?.message).toContain('close failed');
  });
});
