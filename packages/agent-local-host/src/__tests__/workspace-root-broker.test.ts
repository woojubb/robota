// @runs-on win32 (and Linux): a broker is reached through a native pipe there and a socket elsewhere.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createNodeWorkspaceProjectFiles } from '@robota-sdk/agent-framework/node';
import { createProcessMarkers } from '@robota-sdk/agent-os/node-lock';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { startTestBrokerProcess } from '../testing.js';
import { manualTimers } from './fixtures/manual-broker-timers.js';
import { requestWorkspaceRootBroker, startWorkspaceRootBroker } from './helpers/patient-broker.js';
import {
  requestWorkspaceRootBroker as requestWithin,
  startWorkspaceRootBroker as startWithin,
} from '../workspace-root-broker.js';

import type { Socket } from 'node:net';
import type {
  IWorkspaceRootBrokerOptions,
  TWorkspaceRootBrokerResponse,
} from '../workspace-root-broker.js';

vi.mock('@robota-sdk/agent-framework/node', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@robota-sdk/agent-framework/node')>();
  return { ...actual, createNodeWorkspaceProjectFiles: vi.fn(actual.createNodeWorkspaceProjectFiles) };
});

/** The longest a timer runs. */
const LONGEST_LIMIT_MS = 2 ** 31 - 1;

const roots: string[] = [];
const servers: Array<{ close(): Promise<void> }> = [];
const children: ReturnType<typeof spawn>[] = [];
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const fixturePath = fileURLToPath(new URL('./fixtures/workspace-root-broker-server.mjs', import.meta.url));

async function spawnBroker(f: ReturnType<typeof fixture>): Promise<ReturnType<typeof spawn>> {
  const child = spawn(
    process.execPath,
    ['--import', tsx, fixturePath, f.endpoint, f.privateDirectory],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  children.push(child);
  return await new Promise((resolve, reject) => {
    let output = '';
    let errors = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
      if (output.includes('READY\n')) {
        resolve(child);
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => { errors += chunk.toString('utf8'); });
    child.once('exit', (code) => {
      reject(new Error(`Broker child exited ${code}: ${errors}`));
    });
  });
}

async function stopChild(child: ReturnType<typeof spawn>, signal: NodeJS.Signals): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill(signal);
    await once(child, 'exit');
  }
  children.splice(children.indexOf(child), 1);
}

/**
 * An endpoint, the directory its broker keeps its lock in and two project folders. The directory is
 * named wherever a broker starts, because a Windows pipe path has none to hold the lock.
 */
function fixture() {
  const parent = mkdtempSync(join(tmpdir(), 'robota-root-broker-'));
  roots.push(parent);
  const privateDirectory = join(parent, 'private');
  mkdirSync(privateDirectory, { mode: 0o700 });
  const first = join(parent, 'first');
  const second = join(parent, 'second');
  mkdirSync(first);
  mkdirSync(second);
  const endpoint = process.platform === 'win32'
    ? `\\\\.\\pipe\\robota-root-${randomBytes(12).toString('hex')}` : join(privateDirectory, 'broker.sock');
  return { endpoint, privateDirectory, first, second, parent };
}

/** A broker of the fixture in this process, closed after the test. */
async function serve(f: ReturnType<typeof fixture>, options?: IWorkspaceRootBrokerOptions) {
  const server = await startWorkspaceRootBroker(f.endpoint, f.privateDirectory, undefined, options);
  servers.push(server);
  return server;
}

async function approveRoot(f: ReturnType<typeof fixture>) {
  const pending = await requestWorkspaceRootBroker(f.endpoint, { op: 'prepare', root: f.first });
  if (pending.status !== 'prepared') throw new Error('expected a prepared root');
  const approved = await requestWorkspaceRootBroker(f.endpoint, {
    op: 'approve', candidate: pending.candidate, root: f.first,
  });
  if (approved.status !== 'trusted') throw new Error('expected a trusted root');
  return approved.lease;
}

afterEach(async () => {
  await Promise.all(children.splice(0).map((child) => stopChild(child, 'SIGKILL')));
  await Promise.all(servers.splice(0).map((server) => server.close()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it.each([-1, 1.5, NaN, Infinity, 2 ** 31])(
  'refuses a silence limit of %d ms before looking for a socket or starting a broker',
  async (ms) => {
    const invalidEndpoint = '';
    await expect(requestWithin(invalidEndpoint, { op: 'ping' }, undefined, { timeoutMs: ms }))
      .rejects.toThrow('timeoutMs');
    await expect(startWithin(invalidEndpoint, undefined, undefined, { requestTimeoutMs: ms }))
      .rejects.toThrow('requestTimeoutMs');
  },
);

// A writer keeps its original connection open. The ordinary request helper closes after one answer.
async function connectedRequest(endpoint: string, request: object) {
  const socket = createConnection(endpoint);
  socket.on('error', () => socket.destroy());
  const reply = await new Promise<TWorkspaceRootBrokerResponse>((resolve, reject) => {
    let line = '';
    socket.once('connect', () => socket.write(`${JSON.stringify({ version: 1, ...request })}\n`));
    socket.on('data', (chunk: Buffer) => {
      line += chunk.toString('utf8');
      if (line.endsWith('\n')) resolve(JSON.parse(line) as TWorkspaceRootBrokerResponse);
    });
    socket.once('error', reject);
    socket.once('close', () => reject(new Error('The broker closed before answering.')));
  });
  return { ...reply, socket };
}

describe('root broker custody', () => {
  it('refuses PID-based ownership and recognizes a connection-owned writer', async () => {
    const f = fixture();
    await serve(f);
    const fields = { lease: randomUUID(), relativePath: 'session_1/.writer' };
    const old = await connectedRequest(f.endpoint, { op: 'acquireWriter', owner: process.pid, ...fields });
    expect(old).toMatchObject({ status: 'refused', reason: 'malformed' });
    const current = await connectedRequest(f.endpoint, { op: 'holdWriter', ...fields });
    expect(current).toMatchObject({ status: 'refused', reason: 'unknown-lease' });
  });

  it('drops a live marker when the synchronous client exits without releasing it', async () => {
    const f = fixture();
    const released = Promise.withResolvers<void>();
    // The real project writer is Linux-only. Substitute just the target for its marker so every
    // platform exercises the same broker, bridge, held marker and abrupt client exit.
    const files = createNodeWorkspaceProjectFiles();
    const markers = createProcessMarkers(f.first);
    vi.mocked(createNodeWorkspaceProjectFiles).mockReturnValueOnce({
      ...files,
      createMutationBoundary: (...args) => ({
        ...files.createMutationBoundary(...args),
        acquireWriter() {
          const marker = markers.acquire('writer');
          if (marker.status !== 'acquired') return undefined;
          return {
            ...marker.handle,
            release() { marker.handle.release(); released.resolve(); },
          };
        },
      }),
    });
    await serve(f);
    const lease = await approveRoot(f);
    const clientPath = fileURLToPath(new URL('./fixtures/sync-broker-client.mjs', import.meta.url));
    const child = spawn(process.execPath, ['--import', tsx, clientPath, f.endpoint, '0', lease], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    children.push(child);
    const [answer] = await once(child, 'message');
    expect(answer).toMatchObject({ status: 'writerLease' });
    expect(markers.inspect('writer')).toMatchObject({ status: 'held', holder: { self: true } });
    await stopChild(child, 'SIGKILL');
    await released.promise;
    const next = markers.acquire('writer');
    expect(next.status).toBe('acquired');
    if (next.status === 'acquired') next.handle.release();
  });

  it('serves an approved root only while the current name still opens that same object', async () => {
    const f = fixture();
    writeFileSync(join(f.first, 'approved.txt'), 'A');
    writeFileSync(join(f.second, 'outside.txt'), 'B');
    await serve(f);
    const pending = await requestWorkspaceRootBroker(f.endpoint, { op: 'prepare', root: f.first });
    expect(pending.status).toBe('prepared');
    if (pending.status !== 'prepared') return;
    const approved = await requestWorkspaceRootBroker(f.endpoint, {
      op: 'approve', candidate: pending.candidate, root: f.first,
    });
    expect(approved.status).toBe('trusted');
    if (approved.status !== 'trusted') return;
    expect(await requestWorkspaceRootBroker(f.endpoint, {
      op: 'list', lease: approved.lease, segments: [],
    })).toMatchObject({ status: 'entries', entries: [{ name: 'approved.txt', kind: 'file' }] });
    const parked = join(f.parent, 'parked');
    renameSync(f.first, parked);
    renameSync(f.second, f.first);
    expect(await requestWorkspaceRootBroker(f.endpoint, {
      op: 'read', lease: approved.lease, segments: ['outside.txt'], maxBytes: 8,
    })).toMatchObject({ status: 'refused', reason: 'root-changed' });
    expect(await requestWorkspaceRootBroker(f.endpoint, {
      op: 'inspect', root: f.first,
    })).toMatchObject({ status: 'stale/replaced' });
    renameSync(f.first, f.second);
    renameSync(parked, f.first);
    expect(await requestWorkspaceRootBroker(f.endpoint, {
      op: 'read', lease: approved.lease, segments: ['approved.txt'], maxBytes: 8,
    })).toMatchObject({ status: 'bytes', content: Buffer.from('A').toString('base64') });
  });

  it('requires approval again after the broker restarts', async () => {
    const f = fixture();
    const first = await spawnBroker(f);
    const pending = await requestWorkspaceRootBroker(f.endpoint, { op: 'prepare', root: f.first });
    expect(pending.status).toBe('prepared');
    if (pending.status !== 'prepared') return;
    const approved = await requestWorkspaceRootBroker(f.endpoint, {
      op: 'approve', candidate: pending.candidate, root: f.first,
    });
    expect(approved.status).toBe('trusted');
    await stopChild(first, 'SIGKILL');
    await spawnBroker(f);
    expect(await requestWorkspaceRootBroker(f.endpoint, {
      op: 'inspect', root: f.first,
    })).toMatchObject({ status: 'untrusted' });
  });

  it('revokes the held folder through its new name after a rename', async () => {
    const f = fixture();
    await serve(f);
    const prepared = await requestWorkspaceRootBroker(f.endpoint, { op: 'prepare', root: f.first });
    expect(prepared.status).toBe('prepared');
    if (prepared.status !== 'prepared') return;
    expect(await requestWorkspaceRootBroker(f.endpoint, {
      op: 'approve', candidate: prepared.candidate, root: f.first,
    })).toMatchObject({ status: 'trusted' });
    const moved = join(f.parent, 'moved');
    renameSync(f.first, moved);
    expect(await requestWorkspaceRootBroker(f.endpoint, { op: 'inspect', root: moved }))
      .toMatchObject({ status: 'trusted' });
    expect(await requestWorkspaceRootBroker(f.endpoint, { op: 'revoke', root: moved }))
      .toMatchObject({ status: 'revoked' });
    renameSync(moved, f.first);
    expect(await requestWorkspaceRootBroker(f.endpoint, { op: 'inspect', root: f.first }))
      .toMatchObject({ status: 'revoked' });
  });

  it('compares two live prepared roots and keeps B refused after A returns to its pathname', async () => {
    const f = fixture();
    await serve(f);

    const [approved, alias] = await Promise.all([
      requestWorkspaceRootBroker(f.endpoint, { op: 'prepare', root: f.first }),
      requestWorkspaceRootBroker(f.endpoint, { op: 'prepare', root: f.first }),
    ]);
    expect(approved.status).toBe('prepared');
    expect(alias.status).toBe('prepared');
    if (approved.status !== 'prepared' || alias.status !== 'prepared') return;
    expect(await requestWorkspaceRootBroker(f.endpoint, {
      op: 'compare', left: approved.candidate, right: alias.candidate,
    })).toMatchObject({ status: 'same' });

    const parked = join(f.parent, 'parked');
    renameSync(f.first, parked);
    renameSync(f.second, f.first);
    const substituted = await requestWorkspaceRootBroker(f.endpoint, { op: 'prepare', root: f.first });
    expect(substituted.status).toBe('prepared');
    renameSync(f.first, f.second);
    renameSync(parked, f.first);
    if (substituted.status !== 'prepared') return;
    expect(await requestWorkspaceRootBroker(f.endpoint, {
      op: 'compare', left: approved.candidate, right: substituted.candidate,
    })).toMatchObject({ status: 'refused', reason: 'different-root' });
  });

  it('refuses stale candidates, unknown versions, and a second owner of the same endpoint', async () => {
    const f = fixture();
    const server = await serve(f);
    await expect(startWorkspaceRootBroker(f.endpoint, f.privateDirectory)).rejects.toThrow('already owns');
    expect(await requestWorkspaceRootBroker(f.endpoint, { op: 'ping' }))
      .toEqual({ status: 'ready', pid: process.pid });
    expect(await requestWorkspaceRootBroker(f.endpoint, { op: 'ping' }, 999))
      .toMatchObject({ status: 'refused', reason: 'version' });
    const prepared = await requestWorkspaceRootBroker(f.endpoint, { op: 'prepare', root: f.first });
    expect(prepared.status).toBe('prepared');
    if (prepared.status !== 'prepared') return;
    expect(await requestWorkspaceRootBroker(f.endpoint, {
      op: 'release', candidate: prepared.candidate,
    })).toMatchObject({ status: 'released' });
    expect(await requestWorkspaceRootBroker(f.endpoint, {
      op: 'compare', left: prepared.candidate, right: prepared.candidate,
    })).toMatchObject({ status: 'refused', reason: 'unknown-candidate' });

    await server.close();
    servers.splice(servers.indexOf(server), 1);
    await serve(f);
    expect(await requestWorkspaceRootBroker(f.endpoint, {
      op: 'compare', left: prepared.candidate, right: prepared.candidate,
    })).toMatchObject({ status: 'refused', reason: 'unknown-candidate' });
  });

  it('closes an oversized frame without processing a request', async () => {
    const f = fixture();
    await serve(f);
    const outcome = await new Promise<string>((resolve, reject) => {
      const socket = createConnection(f.endpoint);
      let received = '';
      // One byte over and nothing behind it: the broker can only answer once it has read them all.
      socket.on('connect', () => socket.write('x'.repeat(6 * 1_024 * 1_024 + 1)));
      socket.on('data', (chunk: Buffer) => { received += chunk.toString('utf8'); });
      socket.on('end', () => resolve(received));
      socket.on('error', reject);
    });
    expect(JSON.parse(outcome)).toMatchObject({ status: 'refused', reason: 'frame-size' });
  });

  // A Windows pipe lies in no directory; every instance of it carries an owner-only access list instead.
  it.skipIf(process.platform === 'win32')('refuses a non-private endpoint directory', async () => {
    const exposed = join(fixture().parent, 'exposed');
    mkdirSync(exposed, { mode: 0o755 });
    await expect(startWorkspaceRootBroker(join(exposed, 'broker.sock'))).rejects.toThrow('owner-private');
  });

  it('refuses an unsupported filesystem profile', async () => {
    const f = fixture();
    await serve(f);
    // A file system the system itself makes up, at a path every machine of the platform has.
    const unsupported = { linux: '/proc', win32: '\\\\.\\pipe\\' }[process.platform as string] ?? '/dev';
    expect(await requestWorkspaceRootBroker(f.endpoint, {
      op: 'prepare', root: unsupported,
    })).toMatchObject({ status: 'refused', reason: 'root-unavailable' });
  });

  it('restarts after a broker process crash without reviving its prepared roots', async () => {
    const f = fixture();
    const first = await spawnBroker(f);
    const prepared = await requestWorkspaceRootBroker(f.endpoint, { op: 'prepare', root: f.first });
    expect(prepared.status).toBe('prepared');
    if (prepared.status !== 'prepared') return;
    await stopChild(first, 'SIGKILL');

    const restarted = await spawnBroker(f);
    expect(restarted.pid).not.toBe(first.pid);
    expect(await requestWorkspaceRootBroker(f.endpoint, {
      op: 'compare', left: prepared.candidate, right: prepared.candidate,
    })).toMatchObject({ status: 'refused', reason: 'unknown-candidate' });
  });
});

// Only Linux can prove that a project write stays under the approved root; elsewhere every write is refused.
describe.skipIf(process.platform !== 'linux')('root broker checkpoint writer leases', () => {
  async function approvedRoot() {
    const f = fixture();
    await serve(f);
    return { ...f, lease: await approveRoot(f) };
  }
  const claim = (f: { endpoint: string; lease: string }, relativePath: string) =>
    requestWorkspaceRootBroker(f.endpoint, {
      op: 'mutate', lease: f.lease, operationId: randomUUID(), method: 'claimDirectory', relativePath,
    });
  const acquire = (f: { endpoint: string; lease: string }, relativePath: string) =>
    connectedRequest(f.endpoint, { op: 'holdWriter', lease: f.lease, relativePath });
  const holds = (f: { endpoint: string }, writerLease: string) =>
    requestWorkspaceRootBroker(f.endpoint, { op: 'writerLeaseHolds', writerLease });
  const release = (f: { endpoint: string }, writerLease: string) =>
    requestWorkspaceRootBroker(f.endpoint, { op: 'writerLeaseRelease', writerLease });

  it('claims a directory once and reports a later claim as already taken', async () => {
    const f = await approvedRoot();
    expect(await claim(f, 'checkpoints/one')).toMatchObject({ status: 'mutation', value: true });
    expect(await claim(f, 'checkpoints/one')).toMatchObject({ status: 'mutation', value: false });
    expect(existsSync(join(f.first, 'checkpoints', 'one'))).toBe(true);
  });

  it('grants one live lease per directory and a new one after release', async () => {
    const f = await approvedRoot();
    const first = await acquire(f, 'session_1/.writer');
    expect(first.status).toBe('writerLease');
    if (first.status !== 'writerLease') return;
    expect(await holds(f, first.writerLease)).toMatchObject({ status: 'mutation', value: true });
    expect(await acquire(f, 'session_1/.writer')).toMatchObject({ status: 'missing' });
    expect(await acquire(f, 'session_2/.writer')).toMatchObject({ status: 'writerLease' });

    expect(await release(f, first.writerLease)).toMatchObject({ status: 'released' });
    expect(await holds(f, first.writerLease)).toMatchObject({ status: 'mutation', value: false });
    expect(await release(f, first.writerLease)).toMatchObject({ status: 'released' });
    expect(await acquire(f, 'session_1/.writer')).toMatchObject({ status: 'writerLease' });
  });

  it('refuses a lease for a trust lease the broker does not hold', async () => {
    const f = await approvedRoot();
    expect(await acquire({ ...f, lease: randomUUID() }, 'session_1/.writer'))
      .toMatchObject({ status: 'refused', reason: 'unknown-lease' });
  });

  it('ends the leases of a trust lease when that trust is revoked', async () => {
    const f = await approvedRoot();
    const lease = await acquire(f, 'session_1/.writer');
    if (lease.status !== 'writerLease') throw new Error('expected a lease');
    expect(await requestWorkspaceRootBroker(f.endpoint, { op: 'revoke', root: f.first }))
      .toMatchObject({ status: 'revoked' });
    expect(await holds(f, lease.writerLease)).toMatchObject({ status: 'mutation', value: false });
  });

  const remove = (
    f: { endpoint: string; lease: string },
    relativePath: string,
    operationId = randomUUID(),
    budget: { maxEntries?: number; maxMs?: number } = {},
  ) =>
    requestWorkspaceRootBroker(f.endpoint, {
      op: 'mutate',
      lease: f.lease,
      operationId,
      method: 'removeDirectory',
      relativePath,
      ...budget,
    });
  const append = (
    f: { endpoint: string; lease: string },
    method: 'append' | 'appendExisting',
    relativePath: string,
    text: string,
    operationId = randomUUID(),
  ) =>
    requestWorkspaceRootBroker(f.endpoint, {
      op: 'mutate',
      lease: f.lease,
      operationId,
      method,
      relativePath,
      content: Buffer.from(text).toString('base64'),
    });

  it('removes a nested tree in bounded steps and answers a repeated operation id from its record', async () => {
    const f = await approvedRoot();
    const victim = join(f.first, 'state', 'victim');
    mkdirSync(join(victim, 'nested', 'deeper'), { recursive: true });
    writeFileSync(join(victim, 'one.txt'), 'one');
    writeFileSync(join(victim, 'nested', 'deeper', 'two.txt'), 'two');
    writeFileSync(join(f.first, 'state', 'sibling.txt'), 'kept');

    expect(await remove(f, 'state/victim', randomUUID(), { maxEntries: 1 })).toEqual({
      status: 'mutation',
      value: 'partial-budget',
    });
    expect(existsSync(victim)).toBe(true);
    const operationId = randomUUID();
    expect(await remove(f, 'state/victim', operationId)).toEqual({
      status: 'mutation',
      value: 'removed',
    });
    expect(existsSync(victim)).toBe(false);
    expect(readFileSync(join(f.first, 'state', 'sibling.txt'), 'utf8')).toBe('kept');
    mkdirSync(victim);
    // The same operation id is answered from the record: nothing is removed a second time.
    expect(await remove(f, 'state/victim', operationId)).toEqual({
      status: 'mutation',
      value: 'removed',
    });
    expect(existsSync(victim)).toBe(true);
    expect(await remove(f, 'state/victim')).toEqual({ status: 'mutation', value: 'removed' });
    expect(await remove(f, 'state/victim')).toEqual({ status: 'mutation', value: 'absent' });
    expect(await remove(f, 'missing/below/victim')).toEqual({
      status: 'mutation',
      value: 'absent',
    });
    expect(existsSync(join(f.first, 'missing'))).toBe(false);
  });

  it('refuses a removal through a linked ancestor and touches nothing it leads to', async () => {
    const f = await approvedRoot();
    mkdirSync(join(f.second, 'target'), { recursive: true });
    writeFileSync(join(f.second, 'target', 'keep.txt'), 'outside');
    symlinkSync(f.second, join(f.first, 'linked'));

    expect(await remove(f, 'linked/target')).toEqual({
      status: 'refused',
      reason: 'write-outcome-unknown',
    });
    expect(readFileSync(join(f.second, 'target', 'keep.txt'), 'utf8')).toBe('outside');
  });

  it('refuses removal budgets that are not positive whole numbers, and an operation it does not know', async () => {
    const f = await approvedRoot();
    mkdirSync(join(f.first, 'victim'));
    for (const budget of [{ maxEntries: 0 }, { maxMs: 1.5 }, { maxMs: -1 }]) {
      expect(await remove(f, 'victim', randomUUID(), budget)).toEqual({
        status: 'refused',
        reason: 'malformed',
      });
    }
    expect(
      await requestWorkspaceRootBroker(f.endpoint, {
        op: 'mutate',
        lease: f.lease,
        operationId: randomUUID(),
        method: 'removeEverything',
        relativePath: 'victim',
      } as unknown as Parameters<typeof requestWorkspaceRootBroker>[1]),
    ).toEqual({ status: 'refused', reason: 'malformed' });
    expect(existsSync(join(f.first, 'victim'))).toBe(true);
  });

  it('appends without creating only to a file that is there, and answers whether it appended', async () => {
    const f = await approvedRoot();
    expect(await append(f, 'appendExisting', 'logs/late.jsonl', 'late\n')).toEqual({
      status: 'mutation',
      value: false,
    });
    expect(existsSync(join(f.first, 'logs'))).toBe(false);
    mkdirSync(join(f.first, 'logs'));
    expect(await append(f, 'appendExisting', 'logs/late.jsonl', 'late\n')).toEqual({
      status: 'mutation',
      value: false,
    });
    expect(existsSync(join(f.first, 'logs', 'late.jsonl'))).toBe(false);

    expect(await append(f, 'append', 'logs/run.jsonl', 'one\n')).toEqual({
      status: 'mutation',
      value: true,
    });
    const operationId = randomUUID();
    expect(await append(f, 'appendExisting', 'logs/run.jsonl', 'two\n', operationId)).toEqual({
      status: 'mutation',
      value: true,
    });
    expect(await append(f, 'appendExisting', 'logs/run.jsonl', 'two\n', operationId)).toEqual({
      status: 'mutation',
      value: true,
    });
    expect(readFileSync(join(f.first, 'logs', 'run.jsonl'), 'utf8')).toBe('one\ntwo\n');
  });

  it('releases only the writer whose connection ended, even when both came from the same process', async () => {
    const f = await approvedRoot();
    const orphaned = await acquire(f, 'session_1/.writer');
    const running = await acquire(f, 'session_2/.writer');
    if (orphaned.status !== 'writerLease' || running.status !== 'writerLease') {
      throw new Error('expected two leases');
    }
    const closed = once(orphaned.socket, 'close');
    orphaned.socket.end();
    await closed;
    expect(await holds(f, orphaned.writerLease)).toMatchObject({ status: 'mutation', value: false });
    expect(await holds(f, running.writerLease)).toMatchObject({ status: 'mutation', value: true });
    expect(await acquire(f, 'session_1/.writer')).toMatchObject({ status: 'writerLease' });
  });
});

// A Windows pipe leaves nothing behind that a start would have to look at.
describe.skipIf(process.platform === 'win32')('an endpoint left behind by a broker that crashed', () => {
  it('is looked at for as long as the start allows, ten seconds by default', async () => {
    const f = fixture();
    await stopChild(await spawnBroker(f), 'SIGKILL');
    expect(existsSync(f.endpoint)).toBe(true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      // Nothing the endpoint says is heard before this turn ends, so only the time decides.
      const hurried = startWithin(f.endpoint, f.privateDirectory);
      vi.advanceTimersByTime(10_000);
      await expect(hurried).rejects.toThrow('The existing root broker endpoint could not be checked.');
      const patient = startWithin(f.endpoint, f.privateDirectory, undefined, { requestTimeoutMs: 0 });
      vi.advanceTimersByTime(3_600_000);
      servers.push(await patient);
      expect(await requestWorkspaceRootBroker(f.endpoint, { op: 'ping' })).toMatchObject({ status: 'ready' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('root broker lifetime', () => {
  function owned() {
    const f = fixture();
    const state = join(f.parent, 'state');
    return { ...f, state, history: join(state, 'workspace-trust.json') };
  }
  const answers = (endpoint: string) => requestWorkspaceRootBroker(endpoint, { op: 'ping' });
  async function start(f: ReturnType<typeof owned>) {
    const { timers, tick } = manualTimers();
    const broker = await startWorkspaceRootBroker(f.endpoint, f.privateDirectory, f.history, { timers });
    servers.push(broker);
    return { broker, tick };
  }

  it('serves while its user-state root remains and closes once that root is removed', async () => {
    const f = owned();
    const { broker, tick } = await start(f);
    expect(existsSync(f.state)).toBe(true);
    tick();
    expect(await answers(f.endpoint)).toMatchObject({ status: 'ready' });

    rmSync(f.state, { recursive: true, force: true });
    tick();
    await broker.closed;
    await expect(answers(f.endpoint)).rejects.toThrow();
  });

  it('closes once its user-state root is replaced by another directory of the same name', async () => {
    const f = owned();
    const { broker, tick } = await start(f);
    rmSync(f.state, { recursive: true, force: true });
    mkdirSync(f.state);
    tick();
    await broker.closed;
    await expect(answers(f.endpoint)).rejects.toThrow();
  });

  it('answers a stop once it has closed, so the next broker can start at once', async () => {
    const f = owned();
    const { broker } = await start(f);
    expect(await requestWorkspaceRootBroker(f.endpoint, { op: 'stop' }, 999))
      .toEqual({ status: 'refused', reason: 'version' });
    expect(await answers(f.endpoint)).toMatchObject({ status: 'ready' });

    expect(await requestWorkspaceRootBroker(f.endpoint, { op: 'stop' }))
      .toEqual({ status: 'stopped' });
    const next = await start(f);
    expect(await answers(f.endpoint)).toMatchObject({ status: 'ready' });
    await broker.closed;
    await next.broker.close();
  });

  it('ends another open connection unanswered when it is asked to stop', async () => {
    const f = owned();
    await start(f);
    const idle = createConnection(f.endpoint);
    let received = '';
    idle.on('data', (chunk: Buffer) => { received += chunk.toString('utf8'); });
    idle.on('error', () => undefined);
    const ended = new Promise<void>((resolve) => idle.once('close', () => resolve()));
    await once(idle, 'connect');
    // Connections are accepted in order, so an answered request proves the idle one is held.
    await answers(f.endpoint);
    await requestWorkspaceRootBroker(f.endpoint, { op: 'stop' });
    await ended;
    expect(received).toBe('');
  });

  it('drops a silent connection after the limit it was started with', async () => {
    /** A silent connection to a broker with this limit; `ended` gives all it received by its close. */
    const connected = async (requestTimeoutMs: number) => {
      const f = owned();
      servers.push(await startWorkspaceRootBroker(f.endpoint, f.privateDirectory, f.history, { requestTimeoutMs }));
      const silent = createConnection(f.endpoint);
      let received = '';
      silent.on('data', (chunk: Buffer) => { received += chunk.toString('utf8'); });
      silent.on('error', () => undefined);
      const ended = new Promise<string>((resolve) => silent.once('close', () => resolve(received)));
      await once(silent, 'connect');
      return { silent, ended };
    };
    // The patient one connects first, so with one limit for both it would be dropped by then as well.
    const patient = await connected(LONGEST_LIMIT_MS);
    const impatient = await connected(1);
    expect(await impatient.ended).toBe('');
    patient.silent.write(`${JSON.stringify({ version: 1, op: 'ping' })}\n`);
    expect(JSON.parse(await patient.ended)).toEqual({ status: 'ready', pid: process.pid });
  });

  it('gives up on a silent broker after the limit of the request', async () => {
    const f = owned();
    const connections: Socket[] = [];
    const silent = createServer((socket) => { connections.push(socket); });
    silent.listen(f.endpoint);
    await once(silent, 'listening');
    try {
      const outcome = (timeoutMs: number): Promise<unknown> =>
        requestWithin(f.endpoint, { op: 'ping' }, undefined, { timeoutMs })
          .catch((error: unknown) => ({ timeoutMs, error }));
      // The patient one asks first, so with one limit for both it would also be the first to give up.
      const patient = outcome(LONGEST_LIMIT_MS);
      const impatient = outcome(1);
      expect(await Promise.race([patient, impatient]))
        .toEqual({ timeoutMs: 1, error: new Error('Root broker timed out.') });
    } finally {
      const closed = once(silent, 'close');
      silent.close();
      for (const socket of connections) socket.destroy();
      await closed;
    }
  });

  it('ends the broker process once it is asked to stop', async () => {
    const f = owned();
    const broker = await startTestBrokerProcess(['--import', tsx, fixturePath, f.endpoint, f.privateDirectory]);
    servers.push(broker);
    expect(await requestWorkspaceRootBroker(f.endpoint, { op: 'stop' }))
      .toEqual({ status: 'stopped' });
    await expect(broker.exited).resolves.toBeUndefined();
  });

  it('ends the broker process once its user-state root is removed', async () => {
    const f = owned();
    const broker = await startTestBrokerProcess([
      '--import', tsx, fixturePath, f.endpoint, f.privateDirectory, f.history,
    ]);
    servers.push(broker);
    rmSync(f.state, { recursive: true, force: true });
    await expect(broker.exited).resolves.toBeUndefined();
  });
});
