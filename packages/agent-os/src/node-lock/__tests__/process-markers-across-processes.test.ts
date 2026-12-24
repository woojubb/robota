import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { PROCESS_MARKER_SUFFIX, createProcessMarkers } from '../index.js';
import { leaveProcessMarker } from '../testing/index.js';
import { startMarkerProcess } from './marker-process.js';

import type { IMarkerProcess } from './marker-process.js';

const roots: string[] = [];
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

function folder(): string {
  const root = mkdtempSync(join(tmpdir(), 'process-markers-'));
  roots.push(root);
  return join(root, 'markers');
}

async function otherProcess(): Promise<IMarkerProcess> {
  const other = await startMarkerProcess();
  cleanups.push(() => other.kill());
  return other;
}

it('knows a holder in another process as alive, and as gone the moment that process is killed', async () => {
  const directory = folder();
  const other = await otherProcess();
  expect(await other.request({ op: 'acquire', directory, name: 'session_a' })).toEqual({
    status: 'acquired',
  });
  const markers = createProcessMarkers(directory);
  const alive = {
    status: 'held',
    holder: { owner: { pid: other.pid }, self: false, liveness: 'alive' },
  };
  expect(markers.acquire('session_a')).toMatchObject(alive);
  expect(markers.remove('session_a', { force: true })).toMatchObject(alive);
  expect(await other.request({ op: 'holds' })).toEqual({ holds: true });

  await other.kill();
  expect(markers.inspect('session_a')).toMatchObject({
    status: 'held',
    holder: { owner: { pid: other.pid }, self: false, liveness: 'gone' },
  });
  const taken = markers.acquire('session_a');
  expect(taken.status).toBe('acquired');
  if (taken.status === 'acquired') taken.handle.release();
});

it('lets only one of two processes create a marker, and the other once the first released it', async () => {
  const directory = folder();
  const other = await otherProcess();
  const markers = createProcessMarkers(directory);
  const mine = markers.acquire('session_a');
  if (mine.status !== 'acquired') throw new Error('Expected to acquire.');
  cleanups.push(() => mine.handle.release());

  expect(await other.request({ op: 'acquire', directory, name: 'session_a' })).toEqual({
    status: 'held',
  });
  mine.handle.release();
  expect(await other.request({ op: 'acquire', directory, name: 'session_a' })).toEqual({
    status: 'acquired',
  });
  expect(markers.acquire('session_a')).toMatchObject({ status: 'held' });
  await other.request({ op: 'release' });
  expect(markers.inspect('session_a')).toEqual({ status: 'absent' });
});

it('keeps a lent marker standing for the borrower when the lender is killed', async () => {
  const directory = folder();
  const nonce = 'a-lease-nonce';
  const leaseDigest = createHash('sha256').update(nonce, 'utf8').digest('hex');
  const lender = await otherProcess();
  await lender.request({ op: 'acquire', directory, name: 'session_a', leaseDigest });
  const markers = createProcessMarkers(directory);
  const joined = markers.join('session_a', nonce);
  if (joined.status !== 'acquired') throw new Error(`Expected to join, was ${joined.status}.`);
  cleanups.push(() => joined.handle.release());

  await lender.kill();
  expect(joined.handle.holds()).toBe(true);
  expect(markers.inspect('session_a')).toMatchObject({
    holder: { owner: { pid: lender.pid }, self: true, liveness: 'alive' },
  });
  expect(createProcessMarkers(directory).acquire('session_a')).toMatchObject({ status: 'held' });

  joined.handle.release();
  expect(markers.inspect('session_a')).toEqual({ status: 'absent' });
});

it('keeps a lent marker standing for a borrower in another process when the lender lets go', async () => {
  const directory = folder();
  const nonce = 'a-lease-nonce';
  const leaseDigest = createHash('sha256').update(nonce, 'utf8').digest('hex');
  const markers = createProcessMarkers(directory);
  const lent = markers.acquire('session_a', { leaseDigest });
  if (lent.status !== 'acquired') throw new Error('Expected to acquire.');
  cleanups.push(() => lent.handle.release());
  const borrower = await otherProcess();
  expect(await borrower.request({ op: 'join', directory, name: 'session_a', nonce })).toEqual({
    status: 'acquired',
  });

  lent.handle.release();
  expect(markers.inspect('session_a')).toMatchObject({
    holder: { owner: { pid: process.pid }, self: false, liveness: 'alive' },
  });
  expect(await borrower.request({ op: 'holds' })).toEqual({ holds: true });

  await borrower.kill();
  expect(markers.inspect('session_a')).toMatchObject({ holder: { liveness: 'gone' } });
});

it('does not hand its hold to a process the holder starts', async () => {
  const directory = folder();
  const holder = await otherProcess();
  await holder.request({ op: 'acquire', directory, name: 'session_a' });
  const { pid: started } = await holder.request({ op: 'spawn' });
  cleanups.push(() => {
    try {
      process.kill(started as number, 'SIGKILL');
    } catch {
      // It has already ended.
    }
  });

  // Had the started process inherited the open file, the lock would outlive the holder.
  await holder.kill();
  expect(() => process.kill(started as number, 0)).not.toThrow();
  expect(createProcessMarkers(directory).inspect('session_a')).toMatchObject({
    holder: { liveness: 'gone' },
  });
});

it('never removes the marker another process published while this one was looking at the old one', async () => {
  // Each round races an acquire against a process that removes a gone marker and publishes its own.
  // Whichever way it falls, a process that published still holds, and at most one of the two does.
  for (const afterMs of [4, 8, 12]) {
    const directory = folder();
    const path = leaveProcessMarker(directory, 'session_a');
    expect(path.endsWith(PROCESS_MARKER_SUFFIX)).toBe(true);
    const other = await otherProcess();
    expect(await other.request({ op: 'seize', path })).toEqual({ status: 'seized' });

    const replaced = other.reply();
    other.send({ op: 'replace', path, afterMs });
    const mine = createProcessMarkers(directory).acquire('session_a');
    if (mine.status === 'acquired') cleanups.push(() => mine.handle.release());
    const { published } = await replaced;

    expect(mine.status === 'acquired' && published === true).toBe(false);
    if (published === true) expect(await other.request({ op: 'holds' })).toEqual({ holds: true });
    if (mine.status === 'acquired') expect(mine.handle.holds()).toBe(true);
    await other.kill();
  }
});

it.runIf(process.platform !== 'win32')(
  'names an alive holder when the file at a name is another each time it is asked (POSIX: the stand-in moves a file over an open one)',
  async () => {
    const directory = folder();
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const other = await otherProcess();
    // What a look meets when a name is handed on faster than a refused probe is repeated: the name
    // is held at every moment, and never twice through the same file.
    const path = join(directory, `session_a${PROCESS_MARKER_SUFFIX}`);
    expect(await other.request({ op: 'relay', path, files: 80, everyMs: 3 })).toEqual({
      status: 'relaying',
    });

    const markers = createProcessMarkers(directory);
    const alive = {
      status: 'held',
      holder: { owner: { pid: other.pid }, self: false, liveness: 'alive' },
    };
    expect(markers.inspect('session_a')).toMatchObject(alive);
    expect(markers.acquire('session_a')).toMatchObject(alive);
  },
);

it('answers alive, never unknown, to whoever is refused a name that processes keep taking and letting go', async () => {
  const directory = folder();
  const churners = await Promise.all(Array.from({ length: 6 }, () => otherProcess()));
  // Each hold is far shorter than the moment a refused probe is repeated for, so nobody meets a
  // holder that persists: a refusal here comes only from looks or attempts that ran out.
  const holdMs = 4;
  let taken = 0;
  const refused = new Map<string, number>();
  // One round nearly always refuses somebody where a name is opened at once, and another is run when
  // it did not. Where opening a name is slow every asker can get it in its turn, round after round:
  // then nobody was refused, which is no wrong answer either.
  for (let round = 0; round < 4 && refused.size === 0; round += 1) {
    const from = Date.now() + 30;
    const until = from + 300;
    const replies = await Promise.all(
      churners.map((churner) =>
        churner.request({ op: 'churn', directory, name: 'session_a', from, until, holdMs }),
      ),
    );
    for (const reply of replies) {
      taken += reply.taken ?? 0;
      for (const [liveness, count] of Object.entries(reply.refused ?? {})) {
        refused.set(liveness, (refused.get(liveness) ?? 0) + count);
      }
    }
  }

  // Whoever was refused was refused by a process of this kernel that held the name or was taking
  // it: that is alive, and never worded like a marker another machine left.
  expect(taken).toBeGreaterThan(0);
  expect([...refused.keys()].filter((liveness) => liveness !== 'alive')).toEqual([]);
});
