/**
 * The shared runtime host builds the session, owns the transport lifecycle
 * (startAll on start, stopAll on shutdown), and shuts down idempotently. Presentation-free: this test
 * imports no `agent-ui-terminal`/ink.
 */

import { mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { makeCanonicalTempDir } from '../../testing/canonical-temp-dir.js';
import { InteractiveSession } from '../../interactive/interactive-session.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildRuntimeSession, startRuntimeHost } from '../runtime-host.js';
import { SessionSlot } from '../session-slot.js';
import { listResumableSessionSummaries } from '../../interactive/session-persistence.js';
import { createNodeHostSessionStore } from '../../interactive/node-session-stores.js';
import { createTransportFailedOutcome } from '@robota-sdk/agent-interface/transport';
import { createTestFrameworkHost } from '../../testing/framework-host.js';

import type { IAIProvider } from '@robota-sdk/agent-core';
import type { ITransportLifecycleRegistryView } from '@robota-sdk/agent-interface/transport';

const testHost = createTestFrameworkHost();

function stubProvider(): IAIProvider {
  return {
    name: 'runtime-host-test-provider',
    version: '1.0.0',
    async chat() {
      return {
        id: 'a1',
        role: 'assistant',
        content: 'ok',
        state: 'complete',
        timestamp: new Date(),
      };
    },
    async generateResponse() {
      return { content: 'unused' };
    },
    supportsTools() {
      return true;
    },
    validateConfig() {
      return true;
    },
  } as unknown as IAIProvider;
}

/** Watches the timers this worker arms through the globals, until `restore`. */
function watchTimers(): { armed(): number; holding(): string[]; restore(): void } {
  const { setTimeout, clearTimeout, setInterval, clearInterval } = globalThis;
  let count = 0;
  /** The timers that can still fire, each with the place that armed it. */
  const live = new Map<unknown, { timer: NodeJS.Timeout; site: string }>();
  const watch = (timer: NodeJS.Timeout): NodeJS.Timeout => {
    count += 1;
    const site = (new Error().stack ?? '')
      .split('\n')
      .slice(3, 8)
      .map((line) => line.trim());
    live.set(timer, { timer, site: site.join(' | ') });
    return timer;
  };
  const spies = [
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      run: (...args: unknown[]) => void,
      ms?: number,
      ...args: unknown[]
    ) => {
      const timer: NodeJS.Timeout = setTimeout(() => {
        live.delete(timer);
        run(...args);
      }, ms);
      return watch(timer);
    }) as typeof setTimeout),
    vi
      .spyOn(globalThis, 'setInterval')
      .mockImplementation(((...args: Parameters<typeof setInterval>) =>
        watch(setInterval(...args))) as typeof setInterval),
    vi.spyOn(globalThis, 'clearTimeout').mockImplementation((timer) => {
      live.delete(timer);
      clearTimeout(timer);
    }),
    vi.spyOn(globalThis, 'clearInterval').mockImplementation((timer) => {
      live.delete(timer);
      clearInterval(timer);
    }),
  ];
  return {
    armed: () => count,
    holding: () => [...live.values()].filter(({ timer }) => timer.hasRef()).map(({ site }) => site),
    restore: () => {
      for (const spy of spies) spy.mockRestore();
    },
  };
}

function stubRegistry(): ITransportLifecycleRegistryView & {
  startAll: ReturnType<typeof vi.fn>;
  stopAll: ReturnType<typeof vi.fn>;
} {
  return {
    register: vi.fn(),
    startAll: vi.fn(async () => undefined),
    waitForCompletion: vi.fn(async () => []),
    waitForFailure: vi.fn(async () => undefined),
    stopAll: vi.fn(async () => ({ errors: [] })),
  } as ITransportLifecycleRegistryView & {
    startAll: ReturnType<typeof vi.fn>;
    stopAll: ReturnType<typeof vi.fn>;
  };
}

describe('startRuntimeHost', () => {
  let cwd: string;
  let home: string;
  let savedHome: string | undefined;
  let savedProfile: string | undefined;
  let homeRoot: string;
  // `process.env.X = undefined` stores the string "undefined", so restoring means delete-or-assign.
  function restoreHome(): void {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    if (savedProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = savedProfile;
  }
  beforeEach(() => {
    cwd = makeCanonicalTempDir('runtime-host-');
    // Keep the Node home used for plugin directory resolution isolated from the developer's home.
    // The runtime has no ambient user settings source, so this does not admit hooks by itself.
    homeRoot = makeCanonicalTempDir('runtime-host-home-');
    home = join(homeRoot, 'home');
    mkdirSync(home);
    savedHome = process.env.HOME;
    savedProfile = process.env.USERPROFILE;
    process.env.HOME = home;
    process.env.USERPROFILE = home;
  });
  afterEach(() => {
    restoreHome();
    rmSync(homeRoot, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  });

  it('binds transports to the built session before starting the argument-free registry', async () => {
    const registry = stubRegistry();
    const bindTransports = vi.fn();
    const host = await startRuntimeHost({
      session: { model: 'test-model', host: testHost, cwd, provider: stubProvider() },
      transportRegistry: registry,
      bindTransports,
    });

    expect(host.session.current).toBeInstanceOf(InteractiveSession);
    expect(bindTransports).toHaveBeenCalledWith(host.session);
    expect(registry.startAll).toHaveBeenCalledTimes(1);
    expect(registry.startAll).toHaveBeenCalledWith();
    expect(bindTransports.mock.invocationCallOrder[0]).toBeLessThan(
      registry.startAll.mock.invocationCallOrder[0]!,
    );

    await host.shutdown();
  });

  it('refuses a pool.idleGraceMs no timer holds before it builds the session', async () => {
    // A recipe without a working directory is refused as soon as the session is built.
    await expect(
      startRuntimeHost({
        session: { model: 'test-model', host: testHost, cwd: '', provider: stubProvider() },
        pool: { idleGraceMs: Number.POSITIVE_INFINITY },
      }),
    ).rejects.toThrow(
      /^Configuration Error: pool\.idleGraceMs must be a whole number of milliseconds/,
    );
  });

  it('shutdown() leaves no timer holding the event loop open', async () => {
    // The bound exists so a WEDGED subsystem cannot block exit. Its own timer must therefore not
    // become a reason to stay alive: the losing side of a `Promise.race` is not cancelled, so an
    // un-unref'd bound keeps the process alive for its full 5s even when shutdown finished in 1ms.
    //
    // Asserted on the identity of the timers armed during the host's lifetime rather than on elapsed
    // time: a timer armed while the host lived — by the host or the session it built — that has
    // neither run nor been cancelled and still holds the event loop after `shutdown()`. An unref'd
    // timer is accepted; a `clearTimeout → unref()` regression in the host would pass here, and the
    // host's own comment explains why cancelling is the stronger statement.
    const { armed, holding, restore } = watchTimers();
    try {
      const host = await startRuntimeHost({
        session: { model: 'test-model', host: testHost, cwd, provider: stubProvider() },
        transportRegistry: stubRegistry(),
      });
      await host.shutdown();
    } finally {
      restore();
    }

    expect(armed(), 'the watch saw at least the shutdown bound').toBeGreaterThanOrEqual(1);
    const survivors = holding();
    expect(
      survivors,
      `${survivors.length} timer(s) armed during the host's lifetime still hold the event loop after shutdown()`,
    ).toEqual([]);
  });

  it("resolves the isolated home for plugin discovery, not the developer's (control)", () => {
    // `homedir()` follows `process.env.HOME` in Vitest's forked worker. A worker-pool change must
    // preserve this isolation for any test that deliberately admits user plugin discovery.
    expect(homedir()).toBe(home);

    restoreHome();
    expect(homedir()).not.toBe(home);
  });

  it('shutdown() stops the transports and is idempotent', async () => {
    const registry = stubRegistry();
    const host = await startRuntimeHost({
      session: { model: 'test-model', host: testHost, cwd, provider: stubProvider() },
      transportRegistry: registry,
    });

    const shutdownSpy = vi.spyOn(host.session.current, 'shutdown');
    await host.shutdown('first');
    await host.shutdown('second'); // idempotent — no second teardown

    expect(registry.stopAll).toHaveBeenCalledTimes(1);
    expect(shutdownSpy).toHaveBeenCalledTimes(1);
  });

  it('runs without a transport registry (no-op lifecycle)', async () => {
    const host = await startRuntimeHost({
      session: { model: 'test-model', host: testHost, cwd, provider: stubProvider() },
    });
    expect(host.session.current).toBeInstanceOf(InteractiveSession);
    await expect(host.shutdown()).resolves.toBeUndefined();
  });

  it('binds transports to a slot that follows a switch to another session', async () => {
    const registry = stubRegistry();
    const store = createNodeHostSessionStore(join(homeRoot, 'sessions'), { sealing: 'plain' });
    const bindTransports = vi.fn();
    const host = await startRuntimeHost({
      session: {
        model: 'test-model',
        host: testHost,
        cwd,
        provider: stubProvider(),
        sessionStore: store,
      },
      transportRegistry: registry,
      bindTransports,
    });
    const bound = bindTransports.mock.calls[0]![0] as SessionSlot;
    expect(bound).toBe(host.session);
    const first = host.session.current;

    const next = buildRuntimeSession({
      model: 'test-model',
      host: testHost,
      cwd,
      provider: stubProvider(),
      sessionStore: store,
    });
    await next.whenInitialized();
    // Saved once initialized, so a host can list it before making it current.
    expect(listResumableSessionSummaries(store, cwd).map((row) => row.id)).toContain(
      next.getSession().getSessionId(),
    );
    host.session.moveTo(next);

    expect(bound.current).toBe(next);
    expect(bound.getSession().getSessionId()).toBe(next.getSession().getSessionId());
    await first.shutdown();
    await host.shutdown();
  });

  it('shutdown() drains every pooled session, the primary included', async () => {
    const registry = stubRegistry();
    const host = await startRuntimeHost({
      session: { model: 'test-model', host: testHost, cwd, provider: stubProvider() },
      transportRegistry: registry,
      pool: {},
    });
    const pool = host.pool!;
    const primary = host.session.current;
    const lease = await pool.acquire();
    const binding = pool.bind('drive');
    binding.moveTo(lease);
    const pooled = lease.session;
    expect(pooled).not.toBe(primary);
    const primaryShutdown = vi.spyOn(primary, 'shutdown');
    const pooledShutdown = vi.spyOn(pooled, 'shutdown');

    await host.shutdown('bye');

    expect(registry.stopAll).toHaveBeenCalledTimes(1);
    expect(primaryShutdown).toHaveBeenCalledTimes(1);
    expect(pooledShutdown).toHaveBeenCalledTimes(1);
    await expect(pool.acquire()).rejects.toMatchObject({ code: 'stopping' });
  });

  it('hands its own session to the shutdown its host gave, and is over when that is', async () => {
    let finish: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const leave = vi.fn((session: InteractiveSession, message: string) =>
      Promise.all([held, session.shutdown({ message })]).then(() => undefined),
    );
    const host = await startRuntimeHost({
      session: { model: 'test-model', host: testHost, cwd, provider: stubProvider() },
      shutdown: leave,
    });
    const own = host.session.current;

    const over = vi.fn();
    const stopping = host.shutdown('bye').then(over);
    expect(leave.mock.calls).toEqual([[own, 'bye']]);
    await own.shutdown();
    expect(over).not.toHaveBeenCalled();
    finish();
    await stopping;
    expect(over).toHaveBeenCalledOnce();
  });

  it('hands every pooled session to the shutdown its host gave, the primary included', async () => {
    const left: InteractiveSession[] = [];
    const host = await startRuntimeHost({
      session: { model: 'test-model', host: testHost, cwd, provider: stubProvider() },
      pool: {},
      shutdown: async (session, message) => {
        left.push(session);
        await session.shutdown({ message });
      },
    });
    const primary = host.session.current;
    const lease = await host.pool!.acquire();

    await host.shutdown('bye');

    expect(left).toEqual([primary, lease.session]);
  });

  it('is stopped also when the shutdown its host gave rejects', async () => {
    const host = await startRuntimeHost({
      session: { model: 'test-model', host: testHost, cwd, provider: stubProvider() },
      shutdown: async (session) => {
        await session.shutdown();
        throw new Error('nowhere to say it');
      },
    });

    await expect(host.shutdown()).resolves.toBeUndefined();
  });

  it('holds one session and no pool unless asked for one', async () => {
    const host = await startRuntimeHost({
      session: { model: 'test-model', host: testHost, cwd, provider: stubProvider() },
    });
    expect(host.pool).toBeUndefined();
    await host.shutdown();
  });

  it('exposes ordered completion and prompt failure waits from the lifecycle registry', async () => {
    const registry = stubRegistry();
    const failed = createTransportFailedOutcome(2);
    vi.mocked(registry.waitForCompletion).mockResolvedValue([{ name: 'runner', outcome: failed }]);
    vi.mocked(registry.waitForFailure).mockResolvedValue({
      name: 'runner',
      outcome: failed,
    });
    const host = await startRuntimeHost({
      session: { model: 'test-model', host: testHost, cwd, provider: stubProvider() },
      transportRegistry: registry,
    });

    await expect(host.waitForCompletion()).resolves.toEqual([
      { name: 'runner', outcome: { status: 'failed', exitCode: 2 } },
    ]);
    await expect(host.waitForFailure()).resolves.toEqual({
      name: 'runner',
      outcome: { status: 'failed', exitCode: 2 },
    });

    await host.shutdown();
  });
});

describe('buildRuntimeSession recipe invariants', () => {
  it('rejects a missing provider before constructing a session', () => {
    expect(() =>
      buildRuntimeSession({
        model: 'test-model',
        cwd: process.cwd(),
        provider: undefined,
      } as never),
    ).toThrow('buildRuntimeSession: provider is required');
  });

  it('rejects an empty working directory before constructing a session', () => {
    expect(() =>
      buildRuntimeSession({
        model: 'test-model',
        host: testHost,
        cwd: '',
        provider: stubProvider(),
      }),
    ).toThrow('buildRuntimeSession: cwd is required');
  });

  it('rejects an empty injected-session branch before construction', () => {
    expect(() => buildRuntimeSession({ model: 'test-model', session: undefined } as never)).toThrow(
      'buildRuntimeSession: injected session is required',
    );
  });
});
