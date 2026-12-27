import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
/**
 * A client's command never stops or restarts a supervised session, the workspace daemon
 * included. A command that asks the host to exit or restart (`/reset`, `/language`, a provider switch)
 * keeps its saved change, and the client that ran it is told which command stops or starts the
 * session itself. A plain `--serve` still ends on it.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createLanguageCommandModule,
  createResetCommandModule,
} from '@robota-sdk/agent-product/command';
import { InteractiveSession, startRuntimeHost } from '@robota-sdk/agent-framework';
import { createOutboundDelivery, createSessionMessageHandler } from '@robota-sdk/agent-transport';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import { createFrameLog } from '../../__tests__/helpers/frame-log.js';
import { processAdapterInstalled } from '../../__tests__/helpers/serve-startup.js';
import { unlessEnded } from '../../__tests__/helpers/unless-ended.js';

import type { IAIProvider } from '@robota-sdk/agent-core';
import type { IServeModeOptions } from '../serve-mode.js';
import type { ICommandHostAdapters } from '@robota-sdk/agent-framework';
import type { TServerMessage } from '@robota-sdk/agent-transport';

const testHost = createTestFrameworkHost();

const shutdown = vi.fn(async (_reason?: string) => undefined);

vi.mock('@robota-sdk/agent-framework', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@robota-sdk/agent-framework')>();
  return {
    ...actual,
    startRuntimeHost: vi.fn(async () => ({
      session: { current: {} },
      shutdown,
      waitForCompletion: async () => [],
      waitForFailure: () => new Promise(() => undefined),
    })),
  };
});

// The control endpoint is not what these tests exercise; a supervised start only needs one to close.
vi.mock('../../session-inventory/supervised-session-control.js', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../session-inventory/supervised-session-control.js')
  >()),
  startSupervisedControl: async () => ({ close: async () => undefined }),
}));

const { runServeMode } = await import('../serve-mode.js');

const SUPERVISED_ID = '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';

const signalListeners: Array<{ signal: NodeJS.Signals; listener: (...args: unknown[]) => void }> =
  [];
const restores: Array<() => void> = [];

beforeEach(() => {
  shutdown.mockClear();
  vi.mocked(startRuntimeHost).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  for (const { signal, listener } of signalListeners.splice(0))
    process.removeListener(signal, listener);
  for (const restore of restores.splice(0)) restore();
});

function setInteractiveTerminal(interactive: boolean): void {
  const tty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: interactive });
  restores.push(() => {
    if (tty) Object.defineProperty(process.stdout, 'isTTY', tty);
    else Reflect.deleteProperty(process.stdout, 'isTTY');
  });
}

/**
 * Stand in for the launcher on this process's readiness channel: acknowledge the runtime's ready
 * message, so a supervised serve finishes starting. The ack goes to the listener serve mode added,
 * never through the process's own message event, which the test runner listens on too.
 */
function actAsLauncher(): { readonly sent: unknown[]; readonly acknowledged: Promise<void> } {
  const original = process.send;
  restores.push(() => {
    process.send = original;
  });
  const before = new Set(process.listeners('message'));
  const sent: unknown[] = [];
  let announceAcknowledged!: () => void;
  const acknowledged = new Promise<void>((resolve) => (announceAcknowledged = resolve));
  process.send = ((message: unknown, done?: (error: Error | null) => void): boolean => {
    sent.push(message);
    done?.(null);
    if (
      typeof message === 'object' &&
      message !== null &&
      'kind' in message &&
      message.kind === 'acknowledged'
    )
      announceAcknowledged();
    if (
      typeof message === 'object' &&
      message !== null &&
      'kind' in message &&
      message.kind === 'ready'
    ) {
      for (const listener of process.listeners('message')) {
        if (!before.has(listener))
          (listener as (message: unknown) => void)({ kind: 'ack', id: SUPERVISED_ID });
      }
    }
    return true;
  }) as typeof process.send;
  return { sent, acknowledged };
}

function serveOptions(
  args: Partial<IServeModeOptions['args']>,
  adapters: ICommandHostAdapters,
): IServeModeOptions {
  return {
    host: testHost,
    productRuntime: createTestProductRuntime(),
    cwd: '/work/project',
    args: args as IServeModeOptions['args'],
    providerOptions: { provider: {} as IAIProvider },
    sessionStore: undefined as unknown as IServeModeOptions['sessionStore'],
    backgroundTaskRunners: [],
    subagentRunnerFactory: (() =>
      undefined) as unknown as IServeModeOptions['subagentRunnerFactory'],
    commandModules: [],
    commandHostAdapters: adapters,
    transportRegistry: {} as IServeModeOptions['transportRegistry'],
    preset: {},
  };
}

/** Start serve mode, and keep the signal listeners it adds so the test can stop it and clean up. */
async function startServe(
  options: IServeModeOptions,
): Promise<{ run: Promise<void>; stop: () => void }> {
  const before = new Map(
    (['SIGTERM', 'SIGINT'] as const).map((signal) => [signal, new Set(process.listeners(signal))]),
  );
  const started = processAdapterInstalled(options.commandHostAdapters);
  const run = runServeMode(options);
  await unlessEnded(started, run);
  for (const [signal, previous] of before) {
    for (const listener of process.listeners(signal)) {
      if (!previous.has(listener))
        signalListeners.push({ signal, listener: listener as (...args: unknown[]) => void });
    }
  }
  const sigterm = signalListeners.find((entry) => entry.signal === 'SIGTERM');
  return { run, stop: () => sigterm?.listener('SIGTERM') };
}

function createRuntimeSession(): Record<string, unknown> {
  return {
    run: vi.fn().mockResolvedValue('answer'),
    abort: vi.fn(),
    clearHistory: vi.fn(),
    getHistory: vi.fn().mockReturnValue([]),
    injectMessage: vi.fn(),
    getContextState: () => ({
      maxTokens: 100,
      usedTokens: 0,
      usedPercentage: 0,
      remainingPercentage: 100,
    }),
    getSessionId: () => 'session_daemon',
    getMessageCount: () => 0,
    getSystemMessage: vi.fn().mockReturnValue('system'),
    getToolSchemas: vi.fn().mockReturnValue([]),
    getEventService: () => ({ subscribe: () => {}, unsubscribe: () => {} }),
  };
}

/** A session on the adapters serve mode completed, with one client attached over the session protocol. */
function attachClient(
  adapters: ICommandHostAdapters,
): (name: string, args: string) => Promise<TServerMessage> {
  const session = new InteractiveSession({
    host: testHost,
    cwd: process.cwd(),
    session: createRuntimeSession() as never,
    commandModules: [createLanguageCommandModule(), createResetCommandModule()],
    commandHostAdapters: adapters,
  });
  const log = createFrameLog<TServerMessage>(session.whenInitialized());
  const { onMessage } = createSessionMessageHandler({
    session,
    deliver: createOutboundDelivery(log.record, vi.fn()),
    driverId: 'desktop-app',
  });
  return async (name, args) => {
    const seen = log.frames.length;
    onMessage(JSON.stringify({ type: 'command', name, args }));
    return log.until(() =>
      log.frames.slice(seen).find((message) => message.type === 'command_result'),
    );
  };
}

/** Runs every pending timer, then lets the whole teardown chain one of them would start run. */
async function runScheduledTeardown(): Promise<void> {
  await vi.runOnlyPendingTimersAsync();
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function settingsAdapter() {
  return {
    read: () => ({}),
    write: vi.fn<NonNullable<ICommandHostAdapters['settings']>['write']>(),
    delete: vi.fn(() => true),
  };
}

describe('a command in a served runtime', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)(
    'retains %s while the runtime host is starting',
    async (signal) => {
      const started = await startRuntimeHost({} as Parameters<typeof startRuntimeHost>[0]);
      let release!: (host: typeof started) => void;
      const pending = new Promise<typeof started>((resolve) => {
        release = resolve;
      });
      vi.mocked(startRuntimeHost).mockImplementationOnce(() => pending);
      const before = new Map(
        (['SIGTERM', 'SIGINT'] as const).map((name) => [name, new Set(process.listeners(name))]),
      );
      const options = serveOptions({}, {});
      const installed = processAdapterInstalled(options.commandHostAdapters);
      const run = runServeMode(options);
      const early = process
        .listeners(signal)
        .find((listener) => !before.get(signal)!.has(listener));
      early?.(signal);
      expect(shutdown).not.toHaveBeenCalled();
      release(started);
      await unlessEnded(installed, run);
      // Without so early a handler, stop the host after startup: the failed assertion then leaves
      // no live runtime.
      if (!early)
        process.listeners(signal).find((listener) => !before.get(signal)!.has(listener))?.(signal);
      await run;
      for (const [name, previous] of before)
        expect(new Set(process.listeners(name))).toEqual(previous);
      expect(
        early,
        'A signal handler must own the host before startup can expose a client',
      ).toBeDefined();
      expect(shutdown).toHaveBeenCalledExactlyOnceWith(`received ${signal}`);
    },
  );

  it('releases startup signal ownership when host initialization fails', async () => {
    const before = new Map(
      (['SIGTERM', 'SIGINT'] as const).map((name) => [name, new Set(process.listeners(name))]),
    );
    const failure = new Error('Fixture startup failed');
    vi.mocked(startRuntimeHost).mockRejectedValueOnce(failure);
    await expect(runServeMode(serveOptions({}, {}))).rejects.toBe(failure);
    for (const [name, previous] of before)
      expect(new Set(process.listeners(name))).toEqual(previous);
    expect(shutdown).not.toHaveBeenCalled();
  });

  it.each([
    ['standalone CLI', 'CLI has no local browser files (dist/web). Use the npm CLI or the desktop app.'],
    ['separate product', 'webRoot containing index.html'],
  ])('refuses missing browser files before the %s can bind a listener', async (product, advice) => {
    setInteractiveTerminal(true);
    const options = serveOptions({ open: true }, {});
    // The source module has no adjacent built web assets, as in a standalone CLI.
    if (product === 'separate product') {
      const webRoot = mkdtempSync(join(tmpdir(), 'monitor-missing-'));
      restores.push(() => rmSync(webRoot, { recursive: true, force: true }));
      options.productRuntime = {
        ...options.productRuntime,
        artifact: { version: '1.0.0', webRoot },
      };
    }
    await vi.mocked(startRuntimeHost).withImplementation(
      async () => {
        throw new Error('Unexpected runtime startup');
      },
      async () => {
        await expect(runServeMode(options)).rejects.toThrow(advice);
        expect(startRuntimeHost).not.toHaveBeenCalled();
      },
    );
    expect(shutdown).not.toHaveBeenCalled();
  });

  it.each([
    ['monitor files disappear', 'ENOENT'],
    ['the transport has no address', 'requires a listening WebSocket transport'],
  ])('shuts down the runtime host when %s during startup', async (failure, reason) => {
    setInteractiveTerminal(true);
    const webRoot = mkdtempSync(join(tmpdir(), 'monitor-start-failure-'));
    restores.push(() => rmSync(webRoot, { recursive: true, force: true }));
    writeFileSync(join(webRoot, 'index.html'), '<html></html>');
    const options = serveOptions({ open: true }, {});
    options.productRuntime = {
      ...options.productRuntime,
      artifact: { version: '1.0.0', webRoot },
    };
    if (failure === 'monitor files disappear') {
      options.getMonitorWsUrl = () => {
        rmSync(webRoot, { recursive: true, force: true });
        return 'ws://127.0.0.1:1?token=dummy';
      };
    }
    await expect(runServeMode(options)).rejects.toThrow(reason);
    expect(shutdown).toHaveBeenCalledExactlyOnceWith('Monitor could not be served');
  });

  it('refuses noninteractive monitor startup before starting the runtime host', async () => {
    setInteractiveTerminal(false);
    await expect(runServeMode(serveOptions({ open: true }, {}))).rejects.toThrow(
      'Opening the local browser view requires an interactive terminal',
    );
    expect(startRuntimeHost).not.toHaveBeenCalled();
  });

  it('never stops or restarts a daemon, and tells the client how to restart it', async () => {
    const settings = settingsAdapter();
    const options = serveOptions({ daemon: true }, { settings });
    const { run, stop } = await startServe(options);
    const command = attachClient(options.commandHostAdapters);
    // A teardown a command scheduled would be a timer: these stay pending until the test runs them.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const language = await command('language', 'ko');
    const reset = await command('reset', '');

    // Each change is saved before the host is asked to act on it, so the daemon's next start applies it.
    expect(settings.write).toHaveBeenCalledWith({ language: 'ko' });
    expect(settings.delete).toHaveBeenCalledOnce();
    for (const result of [language, reset]) {
      expect(result).toMatchObject({ type: 'command_result', success: false });
      expect(result.type === 'command_result' && result.message).toMatch(
        /test-product daemon stop[\s\S]*test-product daemon start/,
      );
    }
    expect(language.type === 'command_result' && language.message).toContain('The change is saved');
    expect(reset.type === 'command_result' && reset.message).toContain(
      'Detach this client to leave',
    );

    await runScheduledTeardown();
    expect(shutdown).not.toHaveBeenCalled();
    vi.useRealTimers();

    stop();
    await run;
    expect(shutdown).toHaveBeenCalledWith('received SIGTERM');
  });

  it('never stops or restarts a supervised session, and names the command that stops it', async () => {
    const launcher = actAsLauncher();
    const settings = settingsAdapter();
    const cwd = mkdtempSync(join(tmpdir(), 'test-product-serve-daemon-'));
    restores.push(() => rmSync(cwd, { recursive: true, force: true }));
    const options = {
      ...serveOptions({ supervisedSessionId: SUPERVISED_ID }, { settings }),
      cwd,
    };
    const { run, stop } = await startServe(options);
    await unlessEnded(launcher.acknowledged, run);
    expect(launcher.sent).toContainEqual({ kind: 'acknowledged', id: SUPERVISED_ID });
    const command = attachClient(options.commandHostAdapters);
    // A teardown a command scheduled would be a timer: these stay pending until the test runs them.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const language = await command('language', 'ko');
    const reset = await command('reset', '');

    expect(settings.write).toHaveBeenCalledWith({ language: 'ko' });
    expect(settings.delete).toHaveBeenCalledOnce();
    for (const result of [language, reset]) {
      expect(result).toMatchObject({ type: 'command_result', success: false });
      const message = result.type === 'command_result' ? result.message : '';
      expect(message).toContain(`test-product session stop ${SUPERVISED_ID}`);
      expect(message).toContain('test-product session start');
      expect(message).not.toContain('test-product daemon');
    }
    expect(language.type === 'command_result' && language.message).toContain('The change is saved');
    expect(reset.type === 'command_result' && reset.message).toContain(
      'Detach this client to leave',
    );

    await runScheduledTeardown();
    expect(shutdown).not.toHaveBeenCalled();
    vi.useRealTimers();

    stop();
    await run;
    expect(shutdown).toHaveBeenCalledWith('received SIGTERM');
  });

  it('still ends a plain served runtime when a command restarts it', async () => {
    const settings = settingsAdapter();
    const options = serveOptions({}, { settings });
    const { run } = await startServe(options);
    const command = attachClient(options.commandHostAdapters);

    const language = await command('language', 'ko');

    expect(language).toMatchObject({ type: 'command_result', success: true });
    expect(language.type === 'command_result' && language.message).toContain('Restarting...');
    await run;
    expect(shutdown).toHaveBeenCalledWith('command restart: Language change restart');
  });

  it('still ends a plain served runtime when a command exits it', async () => {
    const settings = settingsAdapter();
    const options = serveOptions({}, { settings });
    const { run } = await startServe(options);
    const command = attachClient(options.commandHostAdapters);

    const reset = await command('reset', '');

    expect(reset).toMatchObject({ type: 'command_result', success: true });
    await run;
    expect(shutdown).toHaveBeenCalledWith('command exit (other)');
  });
});
