import { createInventoryRuntime as createTestProductRuntime } from './product-runtime.js';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  acquireSupervisedDaemonStartLock, canonicalDirectory, ensurePrivateDirectory,
} from '@robota-sdk/agent-local-host';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runDaemonCommand, type IDaemonCommandOptions } from '../daemon-command.js';
import { overrideProductSecureMode } from '../../product/session-sealing.js';

import { readRegisteredProcessStartTime } from '@robota-sdk/agent-local-host';
import type { ISupervisedSessionRow } from '../supervised-session-control.js';

const LIVE = '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';
const OTHER = '0f6c3a5e-8c1b-4d2a-9f3e-1a2b3c4d5e6f';
const STARTED = 'fe2c7f72-ecb3-4a05-9bb1-2563ec80e615';
const GENERATION = 'Gq3vK8mP2xR9tY5wZ1aB4c';
const TOKEN = 'a'.repeat(64);
const URL_WITH_TOKEN = `ws://127.0.0.1:43127?token=${TOKEN}`;

let scratch: string;
let workspace: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'rs-daemon-cmd-'));
  workspace = canonicalDirectory(scratch);
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function daemonRow(id: string, overrides: Partial<ISupervisedSessionRow> = {}): ISupervisedSessionRow {
  return {
    id, liveness: 'alive', control: 'available', activity: 'idle', cwd: workspace,
    generation: GENERATION, daemon: true, ...overrides,
  };
}

function harness(rows: readonly ISupervisedSessionRow[], overrides: Partial<IDaemonCommandOptions> = {}) {
  let stdout = '';
  let stderr = '';
  const list = vi.fn(async () => rows);
  const connect = vi.fn(async () => URL_WITH_TOKEN);
  const launch = vi.fn(async () => ({ id: STARTED }));
  const stop = vi.fn(async () => undefined);
  const admit = vi.fn(async () => undefined);
  const trusted = vi.fn(async () => false);
  const options: IDaemonCommandOptions = { productRuntime: createTestProductRuntime(),
    cwd: scratch,
    env: () => ({ PATH: '/bin', PRODUCT_WS_PORT: '7777', PRODUCT_WS_TOKEN: 'inherited' }),
    admit,
    trusted,
    stdout: (text) => { stdout += text; },
    json: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
    root: join(scratch, 'supervised'),
    list: list as unknown as IDaemonCommandOptions['list'],
    connect,
    launch: launch as unknown as IDaemonCommandOptions['launch'],
    stop,
    ...overrides,
  };
  return { options, list, connect, launch, stop, admit, trusted, out: () => stdout, err: () => stderr };
}

describe('test-product daemon', () => {
  it('refuses a secure start with no terminal before taking a lock or launching', async () => {
    const lock = vi.fn(async () => () => {});
    const h = harness([], { lock, openSecureOwner: async () => undefined });
    overrideProductSecureMode(h.options.productRuntime, true);
    expect(await runDaemonCommand(['start'], h.options)).toBe(1);
    expect(h.err()).toMatch(/not started.*secure mode needs an unlock/i);
    expect(h.err()).toContain('test-product daemon start');
    expect(lock).not.toHaveBeenCalled();
    expect(h.launch).not.toHaveBeenCalled();
  });

  it('reports secure daemon status without opening an owner or requesting a URL', async () => {
    const h = harness([daemonRow(LIVE, { secure: { certified: true } })]);
    overrideProductSecureMode(h.options.productRuntime, true);
    expect(await runDaemonCommand(['status', '--json'], h.options)).toBe(0);
    expect(h.connect).not.toHaveBeenCalled();
    expect(JSON.parse(h.out())).toEqual({ running: true, mode: 'secure', id: LIVE, generation: GENERATION, control: 'available', keyring: null, certified: true, verified: false });
    expect(h.out()).not.toContain('url');
  });
  it.each(['new', 'reused'])('reports ignored settings for a successful %s Restricted daemon start', async (mode) => {
    const h = harness(mode === 'new' ? [] : [daemonRow(LIVE, { restricted: true })]);
    expect(await runDaemonCommand(['start', '--restricted-workspace', '--json'], h.options)).toBe(0);
    expect(h.err()).toContain('Restricted workspace mode');
    for (const { relativePath } of h.options.productRuntime.layout.projectSettingsPaths) {
      expect(h.err()).toContain(relativePath);
    }
    expect(h.err().trim().split('\n')).toHaveLength(1);
  });

  it('reports admitted Restricted access for a plain new start without changing its launch choice', async () => {
    const h = harness([], { admit: async () => ({ restricted: true }) });
    expect(await runDaemonCommand(['start', '--json'], h.options)).toBe(0);
    expect(h.err()).toContain('Restricted workspace mode');
    expect(h.err().trim().split('\n')).toHaveLength(1);
    expect(h.launch).toHaveBeenCalledWith(workspace, expect.not.objectContaining({ restricted: true }));
  });

  it('reuses the live daemon of this workspace without admitting or launching', async () => {
    const h = harness([daemonRow(OTHER), daemonRow(LIVE)]);
    expect(await runDaemonCommand(['start', '--json'], h.options)).toBe(0);
    expect(h.list).toHaveBeenCalledWith(h.options.root, undefined, expect.objectContaining({
      cwd: workspace, includeCwd: true, includeGeneration: true, includeDaemon: true,
    }));
    expect(h.launch).not.toHaveBeenCalled();
    expect(h.admit).not.toHaveBeenCalled();
    // Several answered: the first by id is taken, bound to the generation it listed.
    expect(h.connect).toHaveBeenCalledWith(OTHER, h.options.root, GENERATION, { deadline: undefined });
    expect(h.out()).toBe(`${JSON.stringify({ id: OTHER, url: URL_WITH_TOKEN })}\n`);
    expect(h.out().split('\n')).toEqual([expect.any(String), '']);
  });

  it('ignores sessions that are not a live daemon of this workspace', async () => {
    const h = harness([
      daemonRow(LIVE, { daemon: undefined }),
      daemonRow(OTHER, { control: 'unavailable' }),
      daemonRow(STARTED, { cwd: '/elsewhere' }),
    ]);
    expect(await runDaemonCommand(['status'], h.options)).toBe(0);
    expect(h.out()).toBe(`No daemon is running in ${workspace}.\n`);
  });

  it('launches a daemon after admission, with a fresh token for the pipe and no fixed port', async () => {
    const h = harness([]);
    expect(await runDaemonCommand(['start', '--json'], h.options)).toBe(0);
    expect(h.err()).toBe('');
    expect(h.admit).toHaveBeenCalledWith(workspace, { restricted: false });
    expect(h.launch).toHaveBeenCalledTimes(1);
    const [cwd, launchOptions] = h.launch.mock.calls[0] as unknown as [
      string,
      { env: NodeJS.ProcessEnv; daemon: boolean; transportToken: string },
    ];
    expect(cwd).toBe(workspace);
    expect(launchOptions.daemon).toBe(true);
    expect(launchOptions.transportToken).toMatch(/^[0-9a-f]{64}$/u);
    expect(launchOptions.transportToken).not.toBe('inherited');
    expect(JSON.stringify(launchOptions.env)).not.toContain(launchOptions.transportToken);
    expect(launchOptions.env).not.toHaveProperty('PRODUCT_WS_PORT');
    expect(launchOptions.env['PATH']).toBe('/bin');
    expect(h.connect).toHaveBeenCalledWith(STARTED, h.options.root, undefined, { deadline: undefined });
    expect(h.out()).toBe(`${JSON.stringify({ id: STARTED, url: URL_WITH_TOKEN })}\n`);
  });

  it('prints no token without --json', async () => {
    const started = harness([]);
    expect(await runDaemonCommand(['start'], started.options)).toBe(0);
    expect(started.out()).toBe(`Daemon ${STARTED} started in ${workspace}.\n`);
    const reused = harness([daemonRow(LIVE)]);
    expect(await runDaemonCommand(['start'], reused.options)).toBe(0);
    expect(reused.out()).toBe(`Daemon ${LIVE} running in ${workspace}.\n`);
    const status = harness([daemonRow(LIVE)]);
    expect(await runDaemonCommand(['status'], status.options)).toBe(0);
    expect(status.out()).toBe(`Daemon ${LIVE} running in ${workspace}.\n`);
    for (const out of [started.out(), reused.out(), status.out()]) expect(out).not.toContain(TOKEN);
  });

  it('gives the program its JSON apart from what it says to a person', async () => {
    const given: string[] = [];
    const json = (text: string): void => void given.push(text);
    for (const args of [['start', '--json'], ['status', '--json'], ['status']]) {
      const h = harness([daemonRow(LIVE)], { json });
      expect(await runDaemonCommand(args, h.options)).toBe(0);
      expect(h.out()).toBe(args.includes('--json') ? '' : `Daemon ${LIVE} running in ${workspace}.\n`);
    }
    expect(given.map((text) => JSON.parse(text))).toEqual([
      { id: LIVE, url: URL_WITH_TOKEN },
      { running: true, id: LIVE, url: URL_WITH_TOKEN },
    ]);
  });

  it('refuses to launch where admission fails, on stderr with exit 1', async () => {
    const h = harness([], { admit: async () => { throw new Error('Workspace is not trusted.'); } });
    expect(await runDaemonCommand(['start', '--json'], h.options)).toBe(1);
    expect(h.launch).not.toHaveBeenCalled();
    expect(h.out()).toBe('');
    expect(h.err()).toBe('Workspace is not trusted.\n');
  });

  it('reports status as JSON', async () => {
    const none = harness([]);
    expect(await runDaemonCommand(['status', '--json'], none.options)).toBe(0);
    expect(none.out()).toBe('{"running":false}\n');
    const live = harness([daemonRow(LIVE)]);
    expect(await runDaemonCommand(['status', '--json'], live.options)).toBe(0);
    expect(JSON.parse(live.out())).toEqual({ running: true, id: LIVE, url: URL_WITH_TOKEN });
  });

  it('stops the live daemon bound to its generation, and succeeds when none runs', async () => {
    const live = harness([daemonRow(LIVE)]);
    expect(await runDaemonCommand(['stop'], live.options)).toBe(0);
    expect(live.stop).toHaveBeenCalledWith(LIVE, live.options.root, GENERATION, { deadline: undefined });
    expect(live.out()).toBe(`Stopped daemon ${LIVE}.\n`);
    const none = harness([]);
    expect(await runDaemonCommand(['stop'], none.options)).toBe(0);
    expect(none.stop).not.toHaveBeenCalled();
    expect(none.out()).toBe(`No daemon is running in ${workspace}.\n`);
  });

  it('starts a daemon Restricted when a person chose that, in either flag order', async () => {
    for (const args of [
      ['start', '--json', '--restricted-workspace'],
      ['start', '--restricted-workspace', '--json'],
    ]) {
      const h = harness([]);
      expect(await runDaemonCommand(args, h.options)).toBe(0);
      expect(h.admit).toHaveBeenCalledWith(workspace, { restricted: true });
      expect(h.launch).toHaveBeenCalledWith(workspace, expect.objectContaining({ daemon: true, restricted: true }));
    }
  });

  it('does not hand over a daemon with the project configuration for a Restricted start: it names the fix instead', async () => {
    const h = harness([daemonRow(LIVE)]);
    expect(await runDaemonCommand(['start', '--json', '--restricted-workspace'], h.options)).toBe(1);
    expect(h.connect).not.toHaveBeenCalled();
    expect(h.launch).not.toHaveBeenCalled();
    expect(h.out()).toBe('');
    expect(h.err()).toContain('cannot be started Restricted. Run: test-product daemon stop');
  });

  it('reuses a running Restricted daemon for a Restricted start, as a relaunched app asks', async () => {
    const h = harness([daemonRow(LIVE, { restricted: true })]);
    expect(await runDaemonCommand(['start', '--json', '--restricted-workspace'], h.options)).toBe(0);
    expect(h.launch).not.toHaveBeenCalled();
    expect(h.admit).not.toHaveBeenCalled();
    expect(h.out()).toBe(`${JSON.stringify({ id: LIVE, url: URL_WITH_TOKEN })}\n`);
  });

  it('does not quietly hand a plain start a Restricted daemon in a folder trusted since', async () => {
    const h = harness([daemonRow(LIVE, { restricted: true })], { trusted: vi.fn(async () => true) });
    expect(await runDaemonCommand(['start', '--json'], h.options)).toBe(1);
    expect(h.connect).not.toHaveBeenCalled();
    expect(h.err()).toContain(
      `is running Restricted in ${workspace}, which is trusted now. To start it with the project's configuration, run: test-product daemon stop`,
    );
  });

  it('hands a plain start the Restricted daemon of a folder that is not trusted, outside Git included', async () => {
    const h = harness([daemonRow(LIVE, { restricted: true })]);
    expect(await runDaemonCommand(['start', '--json'], h.options)).toBe(0);
    expect(h.trusted).toHaveBeenCalledWith(workspace);
    expect(h.launch).not.toHaveBeenCalled();
    expect(h.out()).toBe(`${JSON.stringify({ id: LIVE, url: URL_WITH_TOKEN })}\n`);
  });

  it('prints usage for an unknown action or flag', async () => {
    for (const args of [
      [],
      ['restart'],
      ['start', '--port'],
      ['start', '--json', '--json'],
      ['status', '--restricted-workspace'],
      ['status', '--json', 'x'],
      ['stop', '--json'],
    ]) {
      const h = harness([]);
      expect(await runDaemonCommand(args, h.options)).toBe(1);
      expect(h.err()).toMatch(/^Usage: test-product daemon start/u);
      expect(h.list).not.toHaveBeenCalled();
    }
  });

  it('connects a reused daemon or stops it, naming the fix when it cannot hand over its connection', async () => {
    const h = harness([daemonRow(LIVE)], { connect: async () => { throw new Error('No connection.'); } });
    expect(await runDaemonCommand(['start', '--json'], h.options)).toBe(1);
    expect(h.launch).not.toHaveBeenCalled();
    expect(h.stop).not.toHaveBeenCalled();
    expect(h.out()).toBe('');
    expect(h.err()).toMatch(/Run: test-product daemon stop\n$/u);
  });

  it('stops the daemon it just launched when that daemon cannot hand over its connection', async () => {
    const h = harness([], { connect: async () => { throw new Error('No connection.'); } });
    h.list.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue([daemonRow(STARTED)]);
    expect(await runDaemonCommand(['start', '--json'], h.options)).toBe(1);
    expect(h.launch).toHaveBeenCalledTimes(1);
    expect(h.stop).toHaveBeenCalledWith(STARTED, h.options.root, GENERATION, { deadline: undefined, cleanup: true });
    expect(h.out()).toBe('');
    expect(h.err()).toBe('No connection.\n');
  });

  it('asks and starts under the deadline of its caller, which once passed does not keep a failed start running', async () => {
    const deadline = new AbortController();
    const h = harness([], { deadline: deadline.signal, connect: async () => { deadline.abort(); throw new Error('No connection.'); } });
    h.list.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue([daemonRow(STARTED)]);
    expect(await runDaemonCommand(['start', '--json'], h.options)).toBe(1);
    const asked = h.list.mock.calls.map((call: readonly unknown[]) => {
      const { deadline: until, cleanup } = call[2] as { deadline?: AbortSignal; cleanup?: boolean };
      return { until, cleanup };
    });
    // What undoes the start has its own time beside a deadline that is up or nearly so.
    expect(asked).toEqual([{ until: deadline.signal }, { until: deadline.signal }, { until: deadline.signal, cleanup: true }]);
    expect(h.launch).toHaveBeenCalledWith(workspace, expect.objectContaining({ deadline: deadline.signal }));
    expect(h.stop).toHaveBeenCalledWith(STARTED, h.options.root, GENERATION, { deadline: deadline.signal, cleanup: true });
  });

  describe('concurrent starts in one workspace', () => {
    const lockFile = (root: string): string =>
      join(root, `.daemon-${createHash('sha256').update(workspace).digest('hex').slice(0, 16)}.lock`);

    it('waits for a start in progress, then reuses its daemon instead of launching another', async () => {
      // The lock's wait pauses only after it has found the lock held, and goes on when told to.
      let foundHeld: () => void = () => {};
      let lookAgain: () => void = () => {};
      const contended = new Promise<void>((resolve) => { foundHeld = resolve; });
      const h = harness([], {
        lock: (directory, supervised, options) => acquireSupervisedDaemonStartLock(directory, supervised, { ...options,
          clock: { now: () => 0, pause: () => new Promise<void>((resolve) => { lookAgain = resolve; foundHeld(); }) } }),
      });
      const root = h.options.root as string;
      const first = await acquireSupervisedDaemonStartLock(workspace, root, { removalHint: 'test-product daemon clear-start-lock' });
      expect(readdirSync(root)).toEqual([expect.stringMatching(/^\.daemon-[0-9a-f]{16}\.lock$/u)]);
      let released = false;
      h.list.mockImplementation(async () => (released ? [daemonRow(LIVE)] : []));
      const second = runDaemonCommand(['start', '--json'], h.options);
      await Promise.race([contended, second.then(() => { throw new Error(`The second start did not wait: ${h.err()}`); })]);
      expect(h.launch).not.toHaveBeenCalled();
      released = true;
      first();
      lookAgain();
      expect(await second).toBe(0);
      expect(h.launch).not.toHaveBeenCalled();
      expect(h.connect).toHaveBeenCalledWith(LIVE, root, GENERATION, { deadline: undefined });
      expect(existsSync(lockFile(root))).toBe(false);
    });

    it('never removes a lock left by a start that is gone: the start refuses and names clear-start-lock', async () => {
      const h = harness([]);
      const root = h.options.root as string;
      ensurePrivateDirectory(root);
      const gone = spawnSync(process.execPath, ['-e', '']).pid;
      writeFileSync(lockFile(root), `${gone} Mon Jan  1 00:00:00 2024`, { mode: 0o600 });
      expect(await runDaemonCommand(['start', '--json'], h.options)).toBe(1);
      expect(h.launch).not.toHaveBeenCalled();
      expect(h.err()).toMatch(/no longer running.*test-product daemon clear-start-lock\n$/u);
      expect(existsSync(lockFile(root))).toBe(true);
    });

    it('clear-start-lock removes a lock whose owner is gone, and only at the user\'s request', async () => {
      const h = harness([]);
      const root = h.options.root as string;
      ensurePrivateDirectory(root);
      const gone = spawnSync(process.execPath, ['-e', '']).pid;
      writeFileSync(lockFile(root), `${gone} Mon Jan  1 00:00:00 2024`, { mode: 0o600 });
      expect(await runDaemonCommand(['clear-start-lock'], h.options)).toBe(0);
      expect(h.out()).toMatch(/^Removed the daemon start lock in /u);
      expect(existsSync(lockFile(root))).toBe(false);
      expect(await runDaemonCommand(['clear-start-lock'], h.options)).toBe(0);
      expect(h.out()).toMatch(/No daemon start lock in /u);
      expect(await runDaemonCommand(['start', '--json'], h.options)).toBe(0);
      expect(h.launch).toHaveBeenCalledTimes(1);
    });

    it('a lock whose pid was reused by another process counts as gone: start refuses, clear-start-lock removes it', async () => {
      const h = harness([]);
      const root = h.options.root as string;
      ensurePrivateDirectory(root);
      // This pid is alive, but not the process that took the lock.
      writeFileSync(lockFile(root), `${process.pid} Mon Jan  1 00:00:00 2024`, { mode: 0o600 });
      expect(await runDaemonCommand(['start', '--json'], h.options)).toBe(1);
      expect(h.err()).toMatch(/no longer running.*test-product daemon clear-start-lock\n$/u);
      expect(h.launch).not.toHaveBeenCalled();
      expect(await runDaemonCommand(['clear-start-lock'], h.options)).toBe(0);
      expect(existsSync(lockFile(root))).toBe(false);
    });

    it('refuses the former daemon unlock alias', async () => {
      const h = harness([]);
      expect(await runDaemonCommand(['unlock'], h.options)).toBe(1);
      expect(h.err()).toContain('daemon clear-start-lock');
    });

    it('clear-start-lock keeps a lock whose start is still running', async () => {
      const h = harness([]);
      const root = h.options.root as string;
      ensurePrivateDirectory(root);
      writeFileSync(lockFile(root), `${process.pid} ${readRegisteredProcessStartTime(process.pid)}`, { mode: 0o600 });
      expect(await runDaemonCommand(['clear-start-lock'], h.options)).toBe(1);
      expect(h.err()).toMatch(/still running.*its lock was kept/u);
      expect(existsSync(lockFile(root))).toBe(true);
    });
  });
});
