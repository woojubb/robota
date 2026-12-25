import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createServer, request } from 'node:http';
import { chmod, lstat, mkdir, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AccountStore } from '../accounts/store.js';
import { adminPaths } from '../admin/paths.js';
import { bindAdminSocket } from '../admin/socket.js';
import { HostError } from '../errors.js';
import { FakeRuntime } from '../runtime/fake.js';
import { DRAIN_MS, FAKE_RUNTIME_SETTING, startServe } from '../serve.js';
import { cleanTempDirs, manualTimers, tempDir } from './harness.js';
import {
  hostEnv,
  JSON_HEADERS,
  rawRequest,
  RECONCILE_MS,
  runCli,
  runServe,
  startHost,
  stopHosts,
} from './admin-harness.js';

afterEach(async () => {
  await stopHosts();
  await cleanTempDirs();
});

const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  );

async function rejection(promise: Promise<unknown>): Promise<HostError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HostError);
  return error as HostError;
}

/** Leaves a socket file behind with nobody listening, as a killed daemon does. */
async function leaveStaleSocket(socket: string): Promise<void> {
  await mkdir(join(socket, '..'), { recursive: true, mode: 0o700 });
  const child = spawn(
    process.execPath,
    [
      '-e',
      'require("net").createServer().listen(process.argv[1], () => console.log("up"))',
      socket,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const exited = once(child, 'exit');
  const listening = await Promise.race([once(child.stdout, 'data'), exited.then(() => undefined)]);
  if (!listening) throw new Error('the process that leaves the socket ended before listening');
  child.kill('SIGKILL');
  await exited;
  expect((await lstat(socket)).isSocket()).toBe(true);
}

describe('admin socket', () => {
  it('is owner-only in an owner-only directory even under a permissive umask', async () => {
    const previous = process.umask(0);
    let host;
    try {
      host = await startHost();
    } finally {
      expect(process.umask(previous)).toBe(0);
    }
    const { dir, socket } = adminPaths(host.env);
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    const info = await lstat(socket);
    expect(info.isSocket()).toBe(true);
    expect(info.mode & 0o777).toBe(0o600);
  });

  it('listens on the socket only, never on a TCP port', async () => {
    const dir = await tempDir();
    const server = createServer();
    const bound = await bindAdminSocket(server, adminPaths(hostEnv(dir)));
    expect(typeof server.address()).toBe('string');
    await new Promise((resolve) => server.close(resolve));
    await bound.release();
  });

  it('refuses a second serve, and the first keeps answering', async () => {
    const first = await startHost();
    const error = await rejection(startHost({ dir: first.dir }));
    expect(error.code).toBe('conflict');
    expect(error.message).toContain('already serving');
    expect((await first.cli(['list'])).code).toBe(0);
    expect(await exists(first.socket)).toBe(true);
  });

  it('replaces a socket left by a dead daemon', async () => {
    const dir = await tempDir();
    const env = hostEnv(dir);
    await leaveStaleSocket(adminPaths(env).socket);
    const host = await startHost({ dir });
    expect((await host.cli(['status'])).code).toBe(0);
  });

  it('lets exactly one of two simultaneous starts take over a stale socket', async () => {
    const dir = await tempDir();
    await leaveStaleSocket(adminPaths(hostEnv(dir)).socket);
    const start = (): ReturnType<typeof startServe> =>
      startServe(hostEnv(dir), {
        log: () => undefined,
        runtime: new FakeRuntime(),
        reconcileMs: RECONCILE_MS,
      });
    const umask = 0o022;
    const previous = process.umask(umask);
    const starting = [start(), start()];
    const umaskWhileStarting = process.umask(umask);
    const results = await Promise.allSettled(starting);
    const umaskAfterwards = process.umask(previous);
    expect([umaskWhileStarting, umaskAfterwards]).toEqual([umask, umask]);
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(((lost[0] as PromiseRejectedResult).reason as HostError).code).toBe('conflict');
    await (won[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof startServe>>>).value.stop();
  });

  it('removes a takeover lock that a dead start left behind', async () => {
    const dir = await tempDir();
    const { socket, dir: runDir } = adminPaths(hostEnv(dir));
    await leaveStaleSocket(socket);
    const lock = join(runDir, '.takeover');
    await mkdir(lock);
    const old = new Date(Date.now() - 60_000);
    await utimes(lock, old, old);
    const host = await startHost({ dir });
    expect((await host.cli(['list'])).code).toBe(0);
  });

  it('does not remove a file that is not a socket', async () => {
    const dir = await tempDir();
    const { socket, dir: runDir } = adminPaths(hostEnv(dir));
    await mkdir(runDir, { recursive: true, mode: 0o700 });
    await writeFile(socket, 'precious');
    const error = await rejection(startHost({ dir }));
    expect(error.message).toContain('not a socket');
    expect((await lstat(socket)).isFile()).toBe(true);
  });

  it('refuses a socket directory that other users can enter', async () => {
    const dir = await tempDir();
    const { dir: runDir } = adminPaths(hostEnv(dir));
    await mkdir(runDir, { recursive: true });
    await chmod(runDir, 0o755);
    const error = await rejection(startHost({ dir }));
    expect(error.message).toContain('accessible to other users');
  });

  it('names a state directory whose socket path would not fit', () => {
    expect(() => adminPaths({ PERSONAL_AGENT_HOST_STATE_DIR: `/tmp/${'x'.repeat(120)}` })).toThrow(
      /too long/u,
    );
  });
});

describe('serve', () => {
  it('refuses to serve without a backend unless the test setting names the fake', async () => {
    const dir = await tempDir();
    const error = await rejection(startServe(hostEnv(dir), { log: () => undefined }));
    expect(error.code).toBe('refused');
    expect(error.message).toContain(FAKE_RUNTIME_SETTING);
    expect(await exists(adminPaths(hostEnv(dir)).socket)).toBe(false);

    const bad = await rejection(
      startServe(hostEnv(dir, { [FAKE_RUNTIME_SETTING]: 'perhaps' }), { log: () => undefined }),
    );
    expect(bad.code).toBe('config-invalid');
  });

  it('serves the fake runtime behind the setting and warns about it', async () => {
    const dir = await tempDir();
    const lines: string[] = [];
    const host = await startServe(hostEnv(dir, { [FAKE_RUNTIME_SETTING]: 'true' }), {
      log: (line) => lines.push(line),
      reconcileMs: RECONCILE_MS,
    });
    try {
      expect(lines.join('\n')).toContain('WARNING');
      const result = await runCli(hostEnv(dir), ['status']);
      expect(result.code).toBe(0);
      expect(result.out).toContain('backend   container');
    } finally {
      await host.stop();
    }
  });

  it('removes the socket on shutdown, twice-safe, and clients then see it gone', async () => {
    const host = await startHost();
    expect(await exists(host.socket)).toBe(true);
    await host.host.stop();
    await host.host.stop();
    expect(await exists(host.socket)).toBe(false);
    expect((await runCli(host.env, ['list'])).code).toBe(5);
  });

  it('keeps the writer lock while a disconnected provider change is still finishing', async () => {
    const first = await startHost();
    expect(
      (
        await first.cli(
          ['add', 'vera', '--provider', 'anthropic', '--model', 'old-model'],
          'sk-x-1',
        )
      ).code,
    ).toBe(0);
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    vi.spyOn(first.runtime, 'verifyProvider').mockImplementationOnce(async () => {
      started.resolve();
      await finish.promise;
    });
    const client = request({
      socketPath: first.socket,
      method: 'PUT',
      path: '/v1/accounts/vera/provider',
      headers: JSON_HEADERS,
    });
    client.on('error', () => undefined);
    client.end(
      JSON.stringify({
        provider: { type: 'anthropic', model: 'new-model' },
        expectedRevision: null,
      }),
    );

    try {
      await started.promise;
      client.destroy();
      const stopped = first.host.stop();
      expect(await rawRequest(first.env, 'GET', '/v1/accounts')).toMatchObject({ status: 503 });
      const openStore = vi.spyOn(AccountStore, 'open');
      try {
        await expect(startHost({ dir: first.dir })).rejects.toMatchObject({ code: 'conflict' });
        expect(openStore).not.toHaveBeenCalled();
      } finally {
        openStore.mockRestore();
      }
      finish.resolve();
      await stopped;
      const second = await startHost({ dir: first.dir });
      const reloaded = await rawRequest(second.env, 'GET', '/v1/accounts/vera');
      expect(reloaded.status).toBe(200);
      expect(JSON.parse(reloaded.body)).toMatchObject({
        result: { provider: { type: 'anthropic', model: 'new-model' }, key: 'set' },
      });
    } finally {
      client.destroy();
      finish.resolve();
    }
  });

  it('releases the writer lock after cutting a request that never sends its body', async () => {
    const timers = manualTimers();
    const first = await startHost({ schedule: timers.schedule });
    const upload = request({
      socketPath: first.socket,
      method: 'POST',
      path: '/v1/accounts',
      headers: { ...JSON_HEADERS, expect: '100-continue', 'content-length': '100' },
    });
    try {
      // The server has started handling the request, but no body will ever arrive.
      const admitted = once(upload, 'continue');
      upload.flushHeaders();
      await admitted;
      const disconnected = new Promise<void>((resolve) => {
        upload.on('error', () => undefined);
        upload.once('close', resolve);
      });
      const stopped = first.host.stop();
      expect(timers.expire(DRAIN_MS)).toBe(1);
      await Promise.all([stopped, disconnected]);
      expect(await exists(first.socket)).toBe(false);
    } finally {
      upload.destroy();
    }
  });

  it('shuts down on SIGTERM and on SIGINT through the real entry point', async () => {
    for (const signal of ['SIGTERM', 'SIGINT']) {
      const dir = await tempDir();
      const env = hostEnv(dir, { [FAKE_RUNTIME_SETTING]: 'true' });
      const signals = new EventEmitter();
      const { serving, done } = runServe(env, signals);
      await serving;
      expect((await runCli(env, ['list'])).code).toBe(0);
      signals.emit(signal);
      const result = await done;
      expect(result.code).toBe(0);
      expect(result.err).toContain(`${signal} received`);
      expect(await exists(adminPaths(env).socket)).toBe(false);
    }
  });

  it('keeps reconciling: a unit that exits is started again', async () => {
    const timers = manualTimers();
    const host = await startHost({ schedule: timers.schedule });
    expect((await host.cli(['add', 'vera', '--provider', 'anthropic'], 'sk-x-1')).code).toBe(0);
    for (const exit of ['first', 'second']) {
      host.runtime.crash('vera');
      expect(timers.expire(RECONCILE_MS), exit).toBe(1);
      await host.host.passEnded();
      expect((await host.runtime.inspect('vera')).state, exit).toBe('running');
    }
  });

  it('finishes a crashed add at start and audits it as recovered', async () => {
    const first = await startHost();
    await first.cli(['add', 'vera', '--provider', 'anthropic'], 'sk-x-1');
    await first.host.stop();
    // Leave the record the way a crash would: provisioning, never finished.
    const { AccountStore } = await import('../accounts/store.js');
    const store = await AccountStore.open(first.dir);
    const record = store.get('vera');
    if (!record) throw new Error('missing');
    await store.put({ ...record, state: 'provisioning' });
    const second = await startHost({ dir: first.dir });
    expect((await second.cli(['list'])).out).toContain('No accounts');
    expect(await second.audit()).toContain('"result":"recovered"');
  });
});
