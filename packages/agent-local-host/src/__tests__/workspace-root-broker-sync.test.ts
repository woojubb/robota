// @runs-on win32 (and Linux): the broker is asked through a native pipe there and a socket elsewhere.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BROKER_SOCKET_NAME } from '../workspace-root-broker-directory.js';
import { workspaceRootBrokerEndpoint } from '../workspace-root-broker-process.js';
import { SyncWorkspaceRootBrokerClient } from '../workspace-root-broker-sync.js';

const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const clientPath = fileURLToPath(new URL('./fixtures/sync-broker-client.mjs', import.meta.url));

const cleanups: Array<() => unknown> = [];
/** How long each request of this process was ready to block it; what ends the block is the worker's answer. */
let blockedFor: unknown[];

beforeEach(() => {
  blockedFor = [];
  const wait = Atomics.wait;
  vi.spyOn(Atomics, 'wait').mockImplementation(((state: Int32Array, index: number, value: number, limit: number) => {
    blockedFor.push(limit);
    return wait(state, index, value);
  }) as typeof Atomics.wait);
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** An endpoint of its own; nothing listens there yet. */
function unusedEndpoint(): string {
  if (process.platform === 'win32') return workspaceRootBrokerEndpoint(join(tmpdir(), randomUUID()));
  const directory = mkdtempSync('/tmp/wbs-');
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, BROKER_SOCKET_NAME);
}

function client(...args: ConstructorParameters<typeof SyncWorkspaceRootBrokerClient>): SyncWorkspaceRootBrokerClient {
  const created = new SyncWorkspaceRootBrokerClient(...args);
  cleanups.push(() => created.close());
  return created;
}

describe('the synchronous broker client', () => {
  it.each([-1, 1.5, NaN, Infinity, 2 ** 31])('refuses a silence limit of %d ms before a request', (timeoutMs) => {
    expect(() => client('unused', { timeoutMs })).toThrow('timeoutMs');
  });

  it('gives up on a silent broker after the limit of its caller', async () => {
    const endpoint = unusedEndpoint();
    const asked = Promise.withResolvers<Socket>();
    const silent = createServer((socket) => {
      cleanups.push(() => socket.destroy());
      socket.on('error', () => undefined);
      socket.once('data', () => asked.resolve(socket));
    });
    silent.listen(endpoint);
    cleanups.push(() => new Promise((resolve) => silent.close(resolve)));
    await once(silent, 'listening');

    // The patient one, in another process, asks first, so with one limit for both it would give up first.
    const patient = spawn(process.execPath, ['--import', tsx, clientPath, endpoint, '0'], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    cleanups.push(() => patient.kill('SIGKILL'));
    const answered = once(patient, 'message');
    const waiting = await asked.promise;
    // This process is blocked while it asks, so nobody answers it.
    expect(client(endpoint, { timeoutMs: 1 }).request({ op: 'ping' })).toEqual({ status: 'refused', reason: 'timeout' });
    waiting.write(`${JSON.stringify({ status: 'ready', pid: 1 })}\n`);
    expect((await answered)[0]).toEqual({ status: 'ready', pid: 1 });
  });

  it.each([
    ['twelve seconds at most by default', undefined, 12_000],
    ['two seconds longer than the broker may be silent', { timeoutMs: 60_000 }, 62_000],
    ['without end when the broker may be', { timeoutMs: 0 }, Infinity],
  ])('blocks its caller %s', (_name, options, limit) => {
    expect(client(unusedEndpoint(), options).request({ op: 'ping' })).toEqual({ status: 'refused', reason: 'connection' });
    expect(blockedFor).toEqual([limit]);
  });
});
