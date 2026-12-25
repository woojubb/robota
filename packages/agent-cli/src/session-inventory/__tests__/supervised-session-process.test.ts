import { createInventoryRuntime as createTestProductRuntime } from './product-runtime.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { stopSupervisedSession } from '@robota-sdk/agent-local-host';
import { createSupervisedTestRoot } from '@robota-sdk/agent-local-host/testing';
import { describe, expect, it } from 'vitest';

import { createChildEnvironment, endChild, stopRuntime } from '../../__tests__/helpers/real-runtime.js';
import {
  connectSupervisedDaemon, linkSupervisedPr, listSupervisedSessions, renameSupervisedSession, unlinkSupervisedPr,
} from '../supervised-session-control.js';
import { launchSupervisedSession } from '../supervised-session-launch.js';

const fixture = fileURLToPath(new URL('./fixtures/supervised-serve-fixture.ts', import.meta.url));
const hungFixture = fileURLToPath(new URL('./fixtures/supervised-hung-start.mjs', import.meta.url));
const stderrCrashFixture = fileURLToPath(
  new URL('./fixtures/supervised-stderr-crash.mjs', import.meta.url),
);
const stderrSecretsFixture = fileURLToPath(
  new URL('./fixtures/supervised-stderr-secrets.mjs', import.meta.url),
);
const SECRET_MARKER = 'SUPERVISED_SECRET_MUST_NOT_APPEAR';

/**
 * Lists until the listing is as expected: for a state that stays once it is reached, so no look can
 * miss it. `deadline` is the test's own, and the last listing is what a test that ran out reports.
 * A control listing is only ever asked for, so nothing announces the change to wait for instead.
 */
async function untilListed(
  list: () => ReturnType<typeof listSupervisedSessions>,
  expected: unknown,
  deadline: AbortSignal,
): Promise<void> {
  for (;;) {
    const rows = await list();
    try {
      expect(rows).toEqual(expected);
      return;
    } catch (error) {
      if (deadline.aborted) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe('detached supervised runtime', () => {
  // The runtime writes its later error when a signal asks for it, and Windows has no such signal.
  it.skipIf(process.platform === 'win32')('keeps a ready host alive when it writes a later error, with its launcher there or gone', async ({ signal: deadline }) => {
    const { scratch, root, remove } = createSupervisedTestRoot();
    // A runtime that outlived its write connects here; one that died of it never does.
    const survivors = createServer((socket) => { socket.destroy(); });
    const survived = join(scratch, 'survived.sock');
    let child: ChildProcess | undefined;
    try {
      survivors.listen(survived);
      await once(survivors, 'listening', { signal: deadline });
      const { id } = await launchSupervisedSession(process.cwd(), {
        productRuntime: createTestProductRuntime(),
        deadline,
        entrypoint: fixture,
        execArgs: ['--import', 'tsx', '--conditions=product-source'],
        env: createChildEnvironment(scratch, { PRODUCT_TEST_SUPERVISED_ROOT: root, PRODUCT_TEST_LATE_STDERR: survived }),
        onSpawn: (spawned) => { child = spawned; },
      });
      const runtime = child;
      const stderr = runtime?.stderr;
      if (!runtime || !stderr) throw new Error('the launcher did not report the process it started');
      const died = once(runtime, 'exit', { signal: deadline }).then(() => {
        throw new Error('The runtime died of a late write to stderr.');
      });
      const writeLate = async (): Promise<void> => {
        const outlived = once(survivors, 'connection', { signal: deadline });
        runtime.kill('SIGUSR2');
        await Promise.race([outlived, died]);
      };
      // The launcher reads on for as long as it is there.
      expect(stderr.destroyed).toBe(false);
      const [[heard]] = await Promise.all([once(stderr, 'data', { signal: deadline }), writeLate()]);
      expect(String(heard)).toBe('late fixture stderr\n');
      // Once it is gone, the runtime's write fails.
      stderr.destroy();
      await writeLate();
      expect(await listSupervisedSessions(root, undefined, { deadline })).toEqual([
        expect.objectContaining({ id, liveness: 'alive', control: 'available' }),
      ]);
    } finally {
      await endChild(child);
      survivors.close();
      remove();
    }
  });

  it('forwards an explicit launch name from the owner without storing it in registration', async ({ signal: deadline }) => {
    const { scratch, root, remove } = createSupervisedTestRoot();
    let id: string | undefined;
    try {
      ({ id } = await launchSupervisedSession(process.cwd(), { productRuntime: createTestProductRuntime(),
        deadline,
        entrypoint: fixture,
        execArgs: ['--import', 'tsx', '--conditions=product-source'],
        env: createChildEnvironment(scratch, { PRODUCT_TEST_SUPERVISED_ROOT: root }),
        name: 'Morning review',
      }));
      await untilListed(() => listSupervisedSessions(root, undefined, { deadline, includeName: true }), [{
        id, liveness: 'alive', control: 'available', activity: 'idle', name: 'Morning review',
      }], deadline);
      await renameSupervisedSession(id, 'Evening review', root, undefined, { deadline });
      expect(await listSupervisedSessions(root, undefined, { deadline, includeName: true })).toEqual([{
        id, liveness: 'alive', control: 'available', activity: 'idle', name: 'Evening review',
      }]);
      expect(JSON.stringify(await listSupervisedSessions(root, undefined, { deadline }))).not.toContain('Evening review');
      expect(readFileSync(join(root, id, 'state.json'), 'utf8')).not.toContain('Morning review');
      expect(readFileSync(join(root, id, 'state.json'), 'utf8')).not.toContain('Evening review');
      const url = 'https://github.com/team/repo/pull/123';
      await linkSupervisedPr(id, url, root, undefined, { deadline });
      expect(await listSupervisedSessions(root, undefined, { deadline, includePr: true, pr: 123 })).toEqual([{
        id, liveness: 'alive', control: 'available', activity: 'idle',
        pr: { url, host: 'github.com', number: 123, kind: 'pull' },
      }]);
      expect(JSON.stringify(await listSupervisedSessions(root, undefined, { deadline }))).not.toContain(url);
      expect(readFileSync(join(root, id, 'state.json'), 'utf8')).not.toContain(url);
      await unlinkSupervisedPr(id, root, undefined, { deadline });
      expect(await listSupervisedSessions(root, undefined, { deadline, includePr: true, pr: 123 })).toEqual([]);
      await stopRuntime(id, root, deadline);
    } finally {
      if (id) {
        try { await stopSupervisedSession(id, root); } catch { /* already stopped */ }
      }
      remove();
    }
  });

  it('runs as a daemon that hands its owner the URL with the token piped to it, never its environment', async ({ signal: deadline }) => {
    const { scratch, root, remove } = createSupervisedTestRoot();
    const token = 'd'.repeat(64);
    let child: ChildProcess | undefined;
    let id: string | undefined;
    try {
      ({ id } = await launchSupervisedSession(process.cwd(), { productRuntime: createTestProductRuntime(),
        deadline,
        entrypoint: fixture,
        execArgs: ['--import', 'tsx', '--conditions=product-source'],
        // The launching CLI may itself hold a token under either name: neither reaches the daemon.
        env: createChildEnvironment(scratch, {
          PRODUCT_TEST_SUPERVISED_ROOT: root,
          PRODUCT_WS_TOKEN: 'e'.repeat(64),
          TEST_PRODUCT_WS_TOKEN: 'f'.repeat(64),
        }),
        transportToken: token,
        daemon: true,
        onSpawn: (spawned) => { child = spawned; },
      }));
      expect(child?.spawnargs).toContain('--daemon');
      expect(child?.spawnargs).toContain('--supervised-transport-token-fd');
      expect(child?.spawnargs.join(' ')).not.toContain(token);
      expect(await listSupervisedSessions(root, undefined, { deadline, includeDaemon: true })).toEqual([{
        id, liveness: 'alive', control: 'available',
        activity: expect.stringMatching(/^(unknown|idle)$/), daemon: true,
      }]);
      // The URL carries the piped token, and the daemon's own environment holds no token name.
      expect(await connectSupervisedDaemon(id, root, undefined, { deadline })).toBe(`ws://127.0.0.1:9?token=${token}&env=`);
      await stopRuntime(id, root, deadline);
    } finally {
      if (id) {
        try { await stopSupervisedSession(id, root); } catch { /* already stopped */ }
      }
      remove();
    }
  });

  it('refuses to start a daemon whose WebSocket transport has no endpoint', async ({ signal: deadline }) => {
    const { scratch, root, remove } = createSupervisedTestRoot();
    let child: ChildProcess | undefined;
    try {
      await expect(launchSupervisedSession(process.cwd(), { productRuntime: createTestProductRuntime(),
        deadline,
        entrypoint: fixture,
        execArgs: ['--import', 'tsx', '--conditions=product-source'],
        env: createChildEnvironment(scratch, { PRODUCT_TEST_SUPERVISED_ROOT: root, PRODUCT_TEST_NO_WS_URL: '1' }),
        transportToken: 'd'.repeat(64),
        daemon: true,
        onSpawn: (spawned) => { child = spawned; },
      })).rejects.toThrow('The daemon has no WebSocket endpoint; enable the ws transport.');
      expect(child?.exitCode !== null || child?.signalCode !== null).toBe(true);
      expect(await listSupervisedSessions(root, undefined, { deadline })).toEqual([]);
    } finally {
      remove();
    }
  });

  // Windows names its control pipe by a digest of the path, so no directory is too long for one.
  it.skipIf(process.platform === 'win32')('refuses to start under a directory too long for its control socket, naming the directory and the fix', async ({ signal: deadline }) => {
    const { scratch, remove } = createSupervisedTestRoot();
    const root = join(scratch, 'x'.repeat(100), 'supervised');
    let child: ChildProcess | undefined;
    try {
      const start = launchSupervisedSession(process.cwd(), { productRuntime: createTestProductRuntime(),
        deadline,
        entrypoint: fixture,
        execArgs: ['--import', 'tsx', '--conditions=product-source'],
        env: createChildEnvironment(scratch, { PRODUCT_TEST_SUPERVISED_ROOT: root }),
        onSpawn: (spawned) => { child = spawned; },
      });
      await expect(start).rejects.toThrow(`Supervised session control socket path is too long under ${root}`);
      await expect(start).rejects.toThrow('Set PRODUCT_USER_STATE_DIR to a shorter absolute path, or set XDG_RUNTIME_DIR to a short private directory');
      expect(child?.exitCode !== null || child?.signalCode !== null).toBe(true);
    } finally {
      remove();
    }
  });

  it('remains available after its launcher disconnects, then shuts down by owned ID', async ({ signal: deadline }) => {
    const { scratch, root, remove } = createSupervisedTestRoot();
    let child: ChildProcess | undefined;
    let id: string | undefined;
    try {
      ({ id } = await launchSupervisedSession(process.cwd(), { productRuntime: createTestProductRuntime(),
        deadline,
        entrypoint: fixture,
        execArgs: ['--import', 'tsx', '--conditions=product-source'],
        env: createChildEnvironment(scratch, { PRODUCT_TEST_SUPERVISED_ROOT: root, PRODUCT_TEST_SECRET_MARKER: SECRET_MARKER }),
        onSpawn: (spawned) => { child = spawned; },
      }));
      expect(child?.connected).toBe(false);
      expect(child?.exitCode).toBeNull();
      const rows = await listSupervisedSessions(root, undefined, { deadline });
      expect(rows).toEqual([{
        id, liveness: 'alive', control: 'available',
        activity: expect.stringMatching(/^(unknown|idle)$/),
      }]);
      expect(await listSupervisedSessions(root, undefined, { deadline, cwd: realpathSync(process.cwd()) })).toEqual([{
        id, liveness: 'alive', control: 'available',
        activity: expect.stringMatching(/^(unknown|idle)$/),
      }]);
      expect(await listSupervisedSessions(root, undefined, { deadline, cwd: realpathSync(scratch) })).toEqual([]);
      expect(JSON.stringify(rows)).not.toContain(realpathSync(process.cwd()));
      expect(readFileSync(join(root, id, 'state.json'), 'utf8')).not.toContain(realpathSync(process.cwd()));
      // The launcher handshake proves the control process is alive, not that async session
      // initialization has finished. It may legitimately report unknown before becoming idle.
      await untilListed(() => listSupervisedSessions(root, undefined, { deadline }), [
        { id, liveness: 'alive', control: 'available', activity: 'idle' },
      ], deadline);
      expect(JSON.stringify(rows)).not.toContain(SECRET_MARKER);
      expect(readFileSync(join(root, id, 'state.json'), 'utf8')).not.toContain(SECRET_MARKER);
      await stopRuntime(id, root, deadline);
      expect(await listSupervisedSessions(root, undefined, { deadline })).toEqual([]);
    } finally {
      if (id) {
        try { await stopSupervisedSession(id, root); } catch { /* already stopped or failed before registration */ }
      }
      if (child?.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      remove();
    }
  });

  it('tells that no such session exists for the id of a runtime that has stopped, naming no path', async ({ signal: deadline }) => {
    const { scratch, root, remove } = createSupervisedTestRoot();
    let id: string | undefined;
    try {
      ({ id } = await launchSupervisedSession(process.cwd(), { productRuntime: createTestProductRuntime(),
        deadline,
        entrypoint: fixture,
        execArgs: ['--import', 'tsx', '--conditions=product-source'],
        env: createChildEnvironment(scratch, { PRODUCT_TEST_SUPERVISED_ROOT: root }),
      }));
      await stopRuntime(id, root, deadline);
      const sentence = `No supervised session ${id} exists.`;
      for (const control of [
        () => stopSupervisedSession(id!, root),
        () => renameSupervisedSession(id!, 'Evening review', root),
        () => linkSupervisedPr(id!, 'https://github.com/team/repo/pull/123', root),
        () => unlinkSupervisedPr(id!, root),
        () => connectSupervisedDaemon(id!, root),
      ]) {
        const error = await control().then(() => undefined, (rejection: unknown) => rejection);
        expect((error as Error | undefined)?.message).toBe(sentence);
        expect((error as Error).message).not.toContain(scratch);
      }
    } finally {
      if (id) {
        try { await stopSupervisedSession(id, root); } catch { /* already stopped */ }
      }
      remove();
    }
  });

  it('does not present a crashed supervisor as a controllable live session', async ({ signal: deadline }) => {
    const { scratch, root, remove } = createSupervisedTestRoot();
    let child: ChildProcess | undefined;
    try {
      const { id } = await launchSupervisedSession(process.cwd(), { productRuntime: createTestProductRuntime(),
        deadline,
        entrypoint: fixture,
        execArgs: ['--import', 'tsx', '--conditions=product-source'],
        env: createChildEnvironment(scratch, { PRODUCT_TEST_SUPERVISED_ROOT: root }),
        onSpawn: (spawned) => { child = spawned; },
      });
      const stopped = new Promise<void>((resolve) => child?.once('exit', () => resolve()));
      child?.kill('SIGKILL');
      await stopped;
      expect(await listSupervisedSessions(root, undefined, { deadline })).toEqual([
        { id, liveness: 'dead', control: 'unavailable', activity: 'unknown' },
      ]);
      expect(await listSupervisedSessions(root, undefined, { deadline, cwd: realpathSync(process.cwd()) })).toEqual([]);
      await expect(stopSupervisedSession(id, root)).rejects.toThrow(/not proven alive/i);
    } finally {
      if (child?.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      remove();
    }
  });

  it('a child that dies before readiness reports its benign stderr exactly', async ({ signal: deadline }) => {
    let child: ChildProcess | undefined;
    try {
      await expect(launchSupervisedSession(process.cwd(), { productRuntime: createTestProductRuntime(),
        deadline,
        entrypoint: stderrCrashFixture,
        execArgs: [],
        env: {},
        onSpawn: (spawned) => { child = spawned; },
      })).rejects.toThrow(
        /^No provider configuration found\. Configure a provider before starting a session\.$/,
      );
    } finally {
      if (child?.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  });

  it('the reported stderr has no ANSI codes and no secret, env or pattern-matched', async ({ signal: deadline }) => {
    const envSecret = 'sk-test-env-credential-abcdefgh12345';
    let child: ChildProcess | undefined;
    let message = '';
    try {
      await launchSupervisedSession(process.cwd(), { productRuntime: createTestProductRuntime(),
        deadline,
        entrypoint: stderrSecretsFixture,
        execArgs: [],
        env: { SUPERVISED_TEST_API_KEY: envSecret },
        onSpawn: (spawned) => { child = spawned; },
      });
      throw new Error('expected launchSupervisedSession to reject');
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    } finally {
      if (child?.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    // No ANSI escape survives (the color codes around "FATAL", nor a bare ESC byte).
    // eslint-disable-next-line no-control-regex -- asserting NO control byte reached the caller
    expect(/\x1b/u.test(message)).toBe(false);
    // Neither secret survives verbatim: the env-credential exact value, or the Bearer token pattern.
    expect(message).not.toContain(envSecret);
    expect(message).not.toContain('sk-live-should-not-leak-1234567890');
    // The benign surrounding text — and that something WAS redacted, not silently dropped — survives.
    expect(message).toContain('FATAL: connection using key [REDACTED] failed');
    expect(message).toContain('Authorization: [REDACTED]');
  });

  it('reaps a detached runtime that refuses startup and ignores graceful termination', async ({ signal: deadline }) => {
    let child: ChildProcess | undefined;
    try {
      await expect(launchSupervisedSession(process.cwd(), { productRuntime: createTestProductRuntime(),
        deadline,
        entrypoint: hungFixture,
        execArgs: [],
        env: {},
        onSpawn: (spawned) => { child = spawned; },
      })).rejects.toThrow(/refused to start/i);
      // On Windows the first signal ends a process at once, so there is nothing left to insist on.
      expect(child?.signalCode).toBe(process.platform === 'win32' ? 'SIGTERM' : 'SIGKILL');
      expect(child?.connected).toBe(false);
    } finally {
      if (child?.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  });

  it('cleans up host and control when the launcher disconnects before acknowledging readiness', async ({ signal: deadline }) => {
    const { scratch, root, remove } = createSupervisedTestRoot();
    const id = randomUUID();
    const child = spawn(process.execPath, [
      '--import', 'tsx', '--conditions=product-source', fixture,
      '--serve', '--supervised-session-id', id,
    ], {
      cwd: process.cwd(),
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: createChildEnvironment(scratch, { PRODUCT_TEST_SUPERVISED_ROOT: root }),
    });
    try {
      const exited = once(child, 'exit', { signal: deadline });
      const [message] = await Promise.race([
        once(child, 'message', { signal: deadline }),
        exited.then(() => { throw new Error('fixture exited before readiness'); }),
      ]);
      expect(message).toEqual({ kind: 'ready', id });
      child.disconnect();
      await exited;
      expect(await listSupervisedSessions(root, undefined, { deadline })).toEqual([]);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      remove();
    }
  });
});
