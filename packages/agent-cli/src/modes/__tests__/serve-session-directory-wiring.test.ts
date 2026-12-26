import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
/**
 * Serve mode keeps its sessions in a pool: the directory is attached to it before the
 * transports start, a switched-to session is built with the runtime's own options, a switch moves
 * only the client that made it, what belongs to the run stays on the primary session, the supervised
 * status covers every live session, and stopping the runtime drains the pool.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Mock } from 'vitest';

import { createServeSessionDirectory } from '@robota-sdk/agent-framework';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import { processAdapterInstalled } from '../../__tests__/helpers/serve-startup.js';
import { unlessEnded } from '../../__tests__/helpers/unless-ended.js';

import type { IAIProvider } from '@robota-sdk/agent-core';
import type { IServeModeOptions } from '../serve-mode.js';
import type { InteractiveSession, SessionSlot } from '@robota-sdk/agent-framework';
import type { ISessionLoopState } from '@robota-sdk/agent-interface/session';

const testHost = createTestFrameworkHost();

interface IFake {
  readonly id: string;
  activity: 'working' | 'needs-input' | 'idle' | undefined;
  loops: ISessionLoopState[];
  shutdown: Mock<() => Promise<void>>;
}

const built: Array<Record<string, unknown>> = [];
const sessions: IFake[] = [];

function fakeSession(id: string): IFake {
  const session = {
    id,
    activity: 'idle' as IFake['activity'],
    loops: [] as ISessionLoopState[],
    isExecuting: () => false,
    getPendingPrompt: () => null,
    getPendingCount: () => 0,
    listBackgroundTasks: () => [],
    getLocalActivityStatus: () => session.activity,
    listSelfPacedLoops: () => session.loops,
    getName: () => undefined,
    getSession: () => ({ getSessionId: () => id }),
    getStatusSnapshot: () => ({ sessionId: id }),
    whenInitialized: async () => undefined,
    on: () => undefined,
    off: () => undefined,
    shutdown: vi.fn(async () => undefined),
  };
  sessions.push(session);
  return session;
}

vi.mock('@robota-sdk/agent-framework', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@robota-sdk/agent-framework')>();
  return {
    ...actual,
    buildRuntimeSession: (options: Record<string, unknown>) => {
      built.push(options);
      return fakeSession(String(options['resumeSessionId'] ?? 'fresh'));
    },
    startRuntimeHost: async (options: {
      bindTransports?: (slot: unknown) => void;
      shutdown?: (session: IFake, message: string) => Promise<void>;
    }) => {
      const slot = { current: fakeSession('initial') };
      options.bindTransports?.(slot);
      return {
        session: slot,
        shutdown: async (message: string) => {
          if (options.shutdown) await options.shutdown(slot.current, message);
          else await actual.shutdownSessionBounded(slot.current, message);
        },
        waitForCompletion: async () => [],
        waitForFailure: () => new Promise(() => undefined),
      };
    },
  };
});

interface ISupervisedCall {
  readonly onStop: () => void;
  readonly getActivity: () => string | undefined;
  readonly getNextLoopAt: () => string | undefined;
  readonly attachTarget: unknown;
  readonly daemon: unknown;
  readonly proceed: () => void;
}
let controlStarted: (call: ISupervisedCall) => void = () => undefined;
/** Resolves with what the next supervised start hands its control endpoint. */
const nextSupervisedControl = (): Promise<ISupervisedCall> =>
  new Promise<ISupervisedCall>((resolve) => (controlStarted = resolve));
const grantBind = vi.fn(async () => undefined);

vi.mock('../../session-inventory/supervised-session-control.js', () => ({
  ensureSupervisedAuditDirectory: () => '/audit',
  resolveSupervisedDirectory: () => '/supervised',
  takeSupervisedGrantHandoff: () => [],
  startSupervisedControl: async (options: {
    readonly onStop: () => void;
    readonly observe?: {
      readonly activity?: () => string | undefined;
      readonly nextLoopAt?: () => string | undefined;
    };
    readonly attachTarget?: unknown;
    readonly daemon?: unknown;
  }) => {
    const { onStop, observe, attachTarget, daemon } = options;
    const getActivity = observe?.activity as () => string | undefined;
    const getNextLoopAt = observe?.nextLoopAt as () => string | undefined;
    await new Promise<void>((proceed) => {
      controlStarted({ onStop, getActivity, getNextLoopAt, attachTarget, daemon, proceed });
    });
    return { close: async () => undefined };
  },
}));
vi.mock('../../external-events/tui-external-event-grants.js', () => ({
  createRebindableExternalEventGrants: () => ({
    bind: grantBind,
    close: async () => undefined,
    receive: vi.fn(),
    countRefusal: vi.fn(),
    adapter: { list: () => [], revoke: vi.fn() },
  }),
}));
vi.mock('../../external-events/external-event-http-host.js', () => ({
  createExternalEventHttpHost: () => ({
    start: async () => ({ port: 8123 }),
    stop: async () => undefined,
  }),
}));
vi.mock('../../external-events/external-event-audit-ring.js', () => ({
  createExternalEventAuditRing: () => () => undefined,
}));

const { runServeMode } = await import('../serve-mode.js');

beforeEach(() => {
  built.length = 0;
  sessions.length = 0;
  grantBind.mockClear();
});

function serveOptions(
  sessionDirectory: IServeModeOptions['sessionDirectory'],
  bindTransports = vi.fn(),
  overrides: { cwd?: string; args?: Record<string, unknown> } = {},
): IServeModeOptions {
  return {
    host: testHost,
    productRuntime: createTestProductRuntime(),
    cwd: overrides.cwd ?? '/work/project',
    args: {
      forkSession: true,
      sessionName: 'launch-name',
      ...overrides.args,
    } as unknown as IServeModeOptions['args'],
    providerOptions: { provider: {} as IAIProvider },
    sessionStore: {
      save: () => undefined,
      load: () => ({ status: 'missing' }),
      list: () => [
        {
          id: 'stored',
          outcome: {
            status: 'valid',
            record: {
              id: 'stored',
              cwd: overrides.cwd ?? '/work/project',
              createdAt: '2026-09-01T00:00:00Z',
              updatedAt: '2026-09-01T00:00:00Z',
              // Non-empty: an EMPTY stored session is what `newSession()` now reuses
              // instead of building fresh, which is a different scenario than this one covers.
              messages: [
                {
                  id: 'stored-m',
                  role: 'user',
                  content: 'hi',
                  state: 'complete',
                  timestamp: new Date('2026-09-01T00:00:00Z'),
                },
              ],
            },
          },
        },
      ],
      delete: () => undefined,
    } as unknown as IServeModeOptions['sessionStore'],
    backgroundTaskRunners: [],
    subagentRunnerFactory: (() =>
      undefined) as unknown as IServeModeOptions['subagentRunnerFactory'],
    commandModules: [],
    commandHostAdapters: {},
    transportRegistry: {} as IServeModeOptions['transportRegistry'],
    bindTransports,
    preset: {},
    resumeSessionId: 'launch-session',
    sessionDirectory,
  };
}

const byId = (id: string): IFake => {
  const found = sessions.find((session) => session.id === id);
  if (found === undefined) throw new Error(`no session ${id}`);
  return found;
};

describe('serve mode session pool wiring', () => {
  it('passes the accepted digest and cancellation to the served builder and rechecks the claimed workspace', async () => {
    const digest = 'a'.repeat(64);
    const record = {
      id: 'stored',
      cwd: '/work/project',
      createdAt: '2026-09-01T00:00:00Z',
      updatedAt: '2026-09-01T00:00:00Z',
      messages: [],
    };
    const outcome = { status: 'valid' as const, record, authorship: 'unverified' as const, digest };
    const directory = createServeSessionDirectory<
      InteractiveSession,
      SessionSlot<InteractiveSession>
    >();
    const bindTransports = vi.fn();
    const base = serveOptions(directory, bindTransports);
    const options: IServeModeOptions = {
      ...base,
      sessionStore: {
        ...base.sessionStore!,
        load: () => outcome,
        list: () => [{ id: record.id, outcome }],
      },
    };
    const started = processAdapterInstalled(options.commandHostAdapters);
    const run = runServeMode(options);
    await unlessEnded(started, run);
    expect(bindTransports).toHaveBeenCalled();
    const owner = directory.bindOwner('drive');
    const question = await owner.ownerDirectory.question('stored');
    expect(question).toMatchObject({ kind: 'accept', digest });
    if (question.kind !== 'accept') throw new Error('Expected owner question');
    await owner.ownerDirectory.openAccepted(
      'stored',
      digest,
      question.questionId,
      new AbortController().signal,
    );
    const created = built.at(-1)!;
    expect(created['acceptedDigest']).toBe(digest);
    expect(created['resumeAdmissionSignal']).toBeInstanceOf(AbortSignal);
    const check = created['checkRestoredRecord'] as (value: typeof record) => void;
    expect(() => check({ ...record, cwd: '/other' })).toThrow(/workspace/);
    expect(() => check(record)).not.toThrow();
    owner.release();
    options.commandHostAdapters.process?.requestExit('other');
    await run;
  });

  it('attaches the directory before binding transports and moves only the client that switched', async () => {
    const directory = createServeSessionDirectory<
      InteractiveSession,
      SessionSlot<InteractiveSession>
    >();
    let listedAtBind: string | undefined;
    const bindTransports = vi.fn(() => {
      listedAtBind = directory.listSessions().currentSessionId;
    });
    const options = {
      ...serveOptions(directory, bindTransports),
      shutdownTimer: () => () => undefined,
    };
    const started = processAdapterInstalled(options.commandHostAdapters);
    const run = runServeMode(options);
    await unlessEnded(started, run);
    expect(bindTransports).toHaveBeenCalled();

    expect(listedAtBind).toBe('initial');
    const client = directory.bind('drive');
    await client.directory.switchSession('stored');
    expect(client.directory.listSessions().currentSessionId).toBe('stored');
    // The runtime's own session, and every other client, stay where they were.
    expect(directory.listSessions().currentSessionId).toBe('initial');
    expect(directory.bind('drive').directory.listSessions().currentSessionId).toBe('initial');
    const switched = built.at(-1)!;
    expect(switched['resumeSessionId']).toBe('stored');
    // A switch opens exactly the stored session: the launch's fork and name do not carry over.
    expect(switched['forkSession']).toBeUndefined();
    expect(switched['sessionName']).toBeUndefined();
    expect(switched['cwd']).toBe('/work/project');

    await client.directory.newSession();
    expect(built.at(-1)!['resumeSessionId']).toBeUndefined();

    // Holding the primary session's shutdown keeps the runtime in the middle of stopping.
    let shutdownAsked!: () => void;
    let releaseShutdown!: () => void;
    const stopping = new Promise<void>((resolve) => (shutdownAsked = resolve));
    byId('initial').shutdown.mockImplementationOnce(() => {
      shutdownAsked();
      return new Promise<void>((resolve) => (releaseShutdown = resolve));
    });
    options.commandHostAdapters.process?.requestExit('other');
    await unlessEnded(stopping, run);
    await expect(client.directory.newSession()).rejects.toThrow('This runtime is stopping.');
    releaseShutdown();
    await run;
    // Stopping drains the pool: every live session is shut down, not only the runtime's own.
    for (const id of ['initial', 'stored', 'fresh']) {
      expect(byId(id).shutdown).toHaveBeenCalledOnce();
    }
  });

  it.each([true, false])(
    'reports a failed primary shutdown once with session persistence set to %s',
    async (persist) => {
      const directory = persist
        ? createServeSessionDirectory<InteractiveSession, SessionSlot<InteractiveSession>>()
        : undefined;
      const shutdownTimer = vi.fn(() => () => undefined);
      const options = {
        ...serveOptions(directory, vi.fn(), { args: { noSessionPersistence: !persist } }),
        shutdownTimer,
      };
      const started = processAdapterInstalled(options.commandHostAdapters);
      const run = runServeMode(options);
      await unlessEnded(started, run);
      const primary = byId('initial');
      primary.shutdown.mockRejectedValue(new Error('a module did not stop'));
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      onTestFinished(() => stderr.mockRestore());

      options.commandHostAdapters.process?.requestExit('other');
      await run;

      expect(primary.shutdown).toHaveBeenCalledOnce();
      expect(shutdownTimer).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 5000);
      expect(stderr).toHaveBeenCalledExactlyOnceWith(
        'Serve: session initial did not shut down: a module did not stop\n',
      );
    },
  );

  it.each([
    {
      what: 'was left before its shutdown had finished',
      shutdown: () => new Promise<void>(() => {}),
      limitPasses: true,
      line: /^Serve: left session stored before its shutdown had finished/u,
    },
    {
      what: 'failed to shut down',
      shutdown: () => Promise.reject(new Error('a module did not stop')),
      limitPasses: false,
      line: /^Serve: session stored did not shut down: a module did not stop\n$/u,
    },
  ])('says that a pooled session $what', async ({ shutdown, limitPasses, line }) => {
    const directory = createServeSessionDirectory<
      InteractiveSession,
      SessionSlot<InteractiveSession>
    >();
    const options: IServeModeOptions = {
      ...serveOptions(directory),
      shutdownTimer: (passLimit) => {
        if (limitPasses) passLimit();
        return () => undefined;
      },
    };
    const started = processAdapterInstalled(options.commandHostAdapters);
    const run = runServeMode(options);
    await unlessEnded(started, run);
    await directory.bind('drive').directory.switchSession('stored');
    byId('stored').shutdown.mockImplementation(shutdown);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    onTestFinished(() => stderr.mockRestore());

    options.commandHostAdapters.process?.requestExit('other');
    await run;

    expect(stderr).toHaveBeenCalledWith(expect.stringMatching(line));
  });

  it('keeps grants on the primary session and reports activity across every live session', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'serve-pool-'));
    const send = vi.fn();
    const originalSend = process.send;
    process.send = send as unknown as typeof process.send;
    try {
      const directory = createServeSessionDirectory<
        InteractiveSession,
        SessionSlot<InteractiveSession>
      >();
      const controlled = nextSupervisedControl();
      const run = runServeMode(
        serveOptions(directory, vi.fn(), {
          cwd,
          args: {
            supervisedSessionId: '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4',
            supervisedExternalEventGrants: true,
          },
        }),
      );
      const settled = run.then(
        () => undefined,
        (error: unknown) => error,
      );
      const control = await unlessEnded(controlled, run);

      expect(grantBind).toHaveBeenCalledTimes(1);
      expect(grantBind).toHaveBeenCalledWith(byId('initial'));
      // An attached terminal binds as a WebSocket client does.
      expect(control.attachTarget).toEqual({ binder: directory });

      const client = directory.bind('drive');
      await client.directory.switchSession('stored');
      // The grants belong to the run: a client's switch leaves them where they were.
      expect(grantBind).toHaveBeenCalledTimes(1);

      expect(control.getActivity()).toBe('idle');
      byId('stored').activity = 'working';
      expect(control.getActivity()).toBe('working');
      byId('stored').activity = 'needs-input';
      byId('initial').activity = 'working';
      expect(control.getActivity()).toBe('needs-input');

      const soon = new Date(Date.now() + 60_000).toISOString();
      const later = new Date(Date.now() + 120_000).toISOString();
      const expires = new Date(Date.now() + 3_600_000).toISOString();
      byId('initial').loops = [
        { phase: 'waiting', nextAllowedAt: later, expiresAt: expires } as ISessionLoopState,
      ];
      byId('stored').loops = [
        { phase: 'waiting', nextAllowedAt: soon, expiresAt: expires } as ISessionLoopState,
      ];
      expect(control.getNextLoopAt()).toBe(soon);

      control.onStop();
      control.proceed();
      expect(await settled).toBeInstanceOf(Error);
      expect(byId('stored').shutdown).toHaveBeenCalled();
    } finally {
      process.send = originalSend;
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('tells its owner whether the daemon runs Restricted', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'serve-daemon-'));
    onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
    for (const restricted of [true, false]) {
      const directory = createServeSessionDirectory<
        InteractiveSession,
        SessionSlot<InteractiveSession>
      >();
      const options: IServeModeOptions = {
        ...serveOptions(directory, vi.fn(), {
          cwd,
          args: { supervisedSessionId: '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4', daemon: true },
        }),
        getMonitorWsUrl: () => 'ws://127.0.0.1:1?token=t',
        ...(restricted
          ? { projectAccess: { status: 'restricted' } as IServeModeOptions['projectAccess'] }
          : {}),
      };
      const controlled = nextSupervisedControl();
      const settled = runServeMode(options).then(
        () => undefined,
        (error: unknown) => error,
      );
      // `settled` resolves with a failure; the wait takes it as the error it is.
      const control = await unlessEnded(
        controlled,
        settled.then((error) => {
          if (error !== undefined) throw error;
        }),
      );
      expect(control.daemon).toMatchObject({ restricted });
      control.onStop();
      control.proceed();
      await settled;
    }
  });

  it('builds each session it switches to with an edit checkpoint store of its own', async () => {
    const stores: object[] = [];
    const directory = createServeSessionDirectory<
      InteractiveSession,
      SessionSlot<InteractiveSession>
    >();
    const bindTransports = vi.fn();
    const options: IServeModeOptions = {
      ...serveOptions(directory, bindTransports),
      createEditCheckpointStore: () => {
        const store = {};
        stores.push(store);
        return store as never;
      },
    };
    const started = processAdapterInstalled(options.commandHostAdapters);
    const run = runServeMode(options);
    await unlessEnded(started, run);

    const client = directory.bind('drive');
    await client.directory.switchSession('stored');
    await client.directory.newSession();

    const pooled = built.map((entry) => entry['editCheckpointStore']);
    expect(pooled).toHaveLength(2);
    // The served session's store was made first; each pooled session got a later, distinct one.
    expect(new Set([stores[0], ...pooled]).size).toBe(3);
    expect(pooled.every((store) => stores.includes(store as object))).toBe(true);

    options.commandHostAdapters.process?.requestExit('other');
    await run;
  });
});
