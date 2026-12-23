import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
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
