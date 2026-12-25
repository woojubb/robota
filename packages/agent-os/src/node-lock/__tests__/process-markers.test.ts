import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  PROCESS_MARKER_SUFFIX,
  ProcessMarkerError,
  createProcessMarkers,
  createProcessMarkersInOpenDirectory,
} from '../index.js';
import { readBootId } from '../machine-identity.js';
import { holdProcessMarker, leaveProcessMarker } from '../testing/index.js';

import type { IProcessMarkerHandle, TProcessMarkerAcquireResult } from '../process-marker-types.js';

const roots: string[] = [];
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

function folder(): string {
  const root = mkdtempSync(join(tmpdir(), 'process-markers-'));
  roots.push(root);
  return join(root, 'markers');
}

function acquired(result: TProcessMarkerAcquireResult): IProcessMarkerHandle {
  if (result.status !== 'acquired') throw new Error(`Expected a handle, was ${result.status}.`);
  cleanups.push(() => result.handle.release());
  return result.handle;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

const markerPath = (directory: string, name: string): string =>
  join(directory, `${name}${PROCESS_MARKER_SUFFIX}`);

describe('a marker one process holds', () => {
  it('stands complete from the moment it is acquired, names this process, and goes on release', () => {
    const directory = folder();
    const markers = createProcessMarkers(directory);
    const handle = acquired(markers.acquire('session_a'));

    expect(readdirSync(directory)).toEqual([`session_a${PROCESS_MARKER_SUFFIX}`]);
    const record = JSON.parse(readFileSync(markerPath(directory, 'session_a'), 'utf8')) as object;
    expect(record).toMatchObject({ pid: process.pid, hostname: hostname() });
    expect(Object.keys(record)).not.toContain('startTime');
    expect(Object.keys(record)).not.toContain('pidNamespace');
    expect(handle.holds()).toBe(true);
    expect(markers.inspect('session_a')).toEqual({
      status: 'held',
      holder: { owner: record, self: true, liveness: 'alive' },
    });

    handle.release();
    handle.release();
    expect(handle.holds()).toBe(false);
    expect(markers.inspect('session_a')).toEqual({ status: 'absent' });
    expect(readdirSync(directory)).toEqual([]);
  });

  it('refuses a second creator, in this process as from another, and admits it after release', () => {
    const directory = folder();
    const first = createProcessMarkers(directory);
    const second = createProcessMarkers(directory);
    const handle = acquired(first.acquire('session_a'));

    const refused = second.acquire('session_a');
    expect(refused).toMatchObject({ status: 'held', holder: { self: true, liveness: 'alive' } });
    expect(handle.holds()).toBe(true);
    acquired(second.acquire('session_b'));

    handle.release();
    expect(acquired(second.acquire('session_a')).holds()).toBe(true);
  });

  it('is refused while another process holds it, which this one does not count as its own', () => {
    const directory = folder();
    const other = holdProcessMarker(directory, 'session_a', { pid: 4242 });
    cleanups.push(() => other.abandon());
    const markers = createProcessMarkers(directory);

    expect(markers.acquire('session_a')).toMatchObject({
      status: 'held',
      holder: { owner: { pid: 4242 }, self: false, liveness: 'alive' },
    });
    expect(markers.inspect('session_a')).toMatchObject({
      status: 'held',
      holder: { self: false, liveness: 'alive' },
    });
  });

  it('creates nothing in the folder when it is refused a name that stands', () => {
    const directory = folder();
    const markers = createProcessMarkers(directory);
    acquired(markers.acquire('held_here'));
    const other = holdProcessMarker(directory, 'held_elsewhere');
    cleanups.push(() => other.abandon());
    leaveProcessMarker(directory, 'unknown', { hostname: 'another-machine', bootId: 'its-boot' });
    const standing = readdirSync(directory).sort();
    // A file created and removed again still moves the folder's modification time on. The pause
    // puts that change past the folder clock of the filesystems this suite runs on, which count in
    // milliseconds or finer; on a coarser clock the check passes without showing anything.
    const modified = (): bigint => statSync(directory, { bigint: true }).mtimeNs;
    const before = modified();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);

    for (const [name, holder] of [
      ['held_here', { self: true, liveness: 'alive' }],
      ['held_elsewhere', { self: false, liveness: 'alive' }],
      ['unknown', { self: false, liveness: 'unknown' }],
    ] as const) {
      expect(markers.acquire(name)).toMatchObject({ status: 'held', holder });
    }
    expect(modified()).toBe(before);
    expect(readdirSync(directory).sort()).toEqual(standing);
  });

  it('answers for a marker of its own from the files it holds open, and asks the kernel about another', () => {
    const directory = folder();
    const markers = createProcessMarkers(directory);
    acquired(markers.acquire('session_a'));
    const other = holdProcessMarker(directory, 'session_b');
    cleanups.push(() => other.abandon());
    // A refused probe is asked again after a pause, which is the only thing here that waits.
    const pauses = vi.spyOn(Atomics, 'wait');
    cleanups.push(() => pauses.mockRestore());

    expect(markers.inspect('session_a')).toMatchObject({ holder: { self: true } });
    expect(markers.acquire('session_a')).toMatchObject({ status: 'held', holder: { self: true } });
    expect(pauses).not.toHaveBeenCalled();

    expect(markers.inspect('session_b')).toMatchObject({ holder: { self: false } });
    expect(pauses).toHaveBeenCalled();
  });

  it('runs a guarded operation only while the marker is still its own', () => {
    const directory = folder();
    const markers = createProcessMarkers(directory);
    const handle = acquired(markers.acquire('session_a'));
    expect(handle.withGuard(() => 'written')).toEqual({ status: 'ran', value: 'written' });

    // Another machine sharing the folder cannot see this lock, and removed the marker by force.
    rmSync(markerPath(directory, 'session_a'));
    let ran = false;
    expect(handle.withGuard(() => (ran = true))).toEqual({ status: 'lost' });
    expect(ran).toBe(false);
    expect(handle.holds()).toBe(false);

    // What it published since is not this handle's, and its release leaves it alone.
    const other = holdProcessMarker(directory, 'session_a');
    cleanups.push(() => other.abandon());
    expect(handle.holds()).toBe(false);
    handle.release();
    expect(existsSync(markerPath(directory, 'session_a'))).toBe(true);
    expect(handle.withGuard(() => 'late')).toEqual({ status: 'lost' });
  });
});

describe('a marker nobody holds', () => {
  it('left on this kernel and filesystem is gone: the next acquire removes it and takes its place', () => {
    const directory = folder();
    leaveProcessMarker(directory, 'session_a', { pid: 4242 });
    const markers = createProcessMarkers(directory);
    expect(markers.inspect('session_a')).toMatchObject({
      status: 'held',
      holder: { owner: { pid: 4242 }, self: false, liveness: 'gone' },
    });

    const handle = acquired(markers.acquire('session_a'));
    expect(handle.holds()).toBe(true);
    expect(markers.inspect('session_a')).toMatchObject({
      holder: { owner: { pid: process.pid }, self: true, liveness: 'alive' },
    });
  });

  it('left by this kernel under another host name is gone all the same', () => {
    const directory = folder();
    // A container of the same kernel: its boot is this one, whatever it is called.
    leaveProcessMarker(directory, 'session_a', { hostname: 'another-container' });
    const liveness = readBootId() === undefined ? 'unknown' : 'gone';
    expect(createProcessMarkers(directory).inspect('session_a')).toMatchObject({
      holder: { liveness },
    });
  });

  it('left by an earlier boot of this machine is gone', () => {
    const directory = folder();
    leaveProcessMarker(directory, 'session_a', { bootId: 'an-earlier-boot', device: 'any' });
    const markers = createProcessMarkers(directory);
    // Where the platform states no boot, the machine stands in for the kernel and the device decides.
    const liveness = readBootId() === undefined ? 'unknown' : 'gone';
    expect(markers.inspect('session_a')).toMatchObject({ holder: { liveness } });
  });

  it('whose record states no boot is judged by its machine: gone on this filesystem', () => {
    const directory = folder();
    leaveProcessMarker(directory, 'session_a', { bootId: undefined });
    leaveProcessMarker(directory, 'session_b', { bootId: undefined, hostname: 'another-machine' });
    const markers = createProcessMarkers(directory);
    expect(markers.inspect('session_a')).toMatchObject({ holder: { liveness: 'gone' } });
    expect(markers.inspect('session_b')).toMatchObject({ holder: { liveness: 'unknown' } });
  });

  it.each([
    ['another machine', { hostname: 'another-machine', bootId: 'its-boot' }],
    [
      'a machine of this name with another machine id',
      { machineId: 'another', bootId: 'its-boot' },
    ],
    ['this kernel through another filesystem', { device: 'another-filesystem' }],
  ])('left by %s is unknown: it stands, and nothing is changed', (_label, fields) => {
    const directory = folder();
    const path = leaveProcessMarker(directory, 'session_a', fields);
    const before = readFileSync(path, 'utf8');
    const markers = createProcessMarkers(directory);

    expect(markers.acquire('session_a')).toMatchObject({
      status: 'held',
      holder: { owner: fields, self: false, liveness: 'unknown' },
    });
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(readdirSync(directory)).toEqual([`session_a${PROCESS_MARKER_SUFFIX}`]);
  });

  it.each([
    ['is empty', ''],
    ['is not JSON', 'not a record'],
    ['states no device', JSON.stringify({ pid: 4242, hostname: hostname() })],
    ['states no pid', JSON.stringify({ device: '1' })],
    [
      'carries a lease digest that is not one',
      JSON.stringify({ pid: 1, device: '1', leaseDigest: 'x' }),
    ],
    ['is larger than a record', JSON.stringify({ pid: 1, device: '1', padding: 'x'.repeat(5000) })],
  ])('whose record %s is unknown, with no owner to name', (_label, content) => {
    const directory = folder();
    mkdirSync(directory, { recursive: true });
    writeFileSync(markerPath(directory, 'session_a'), content);
    const markers = createProcessMarkers(directory);
    const unknown = { status: 'held', holder: { self: false, liveness: 'unknown' } };
    expect(markers.inspect('session_a')).toEqual(unknown);
    expect(markers.acquire('session_a')).toEqual(unknown);
    expect(readFileSync(markerPath(directory, 'session_a'), 'utf8')).toBe(content);
  });

  it('that is a directory is unknown and is not removed, even by force', () => {
    const directory = folder();
    mkdirSync(markerPath(directory, 'session_a'), { recursive: true });
    const markers = createProcessMarkers(directory);
    const unknown = { status: 'held', holder: { self: false, liveness: 'unknown' } };
    expect(markers.acquire('session_a')).toEqual(unknown);
    expect(markers.remove('session_a', { force: true })).toEqual(unknown);
    expect(markers.join('session_a', 'nonce')).toEqual(unknown);
    expect(statSync(markerPath(directory, 'session_a')).isDirectory()).toBe(true);
  });
});

describe('removing a marker', () => {
  it('removes one whose holder is gone, without force', () => {
    const directory = folder();
    leaveProcessMarker(directory, 'session_a', { pid: 4242 });
    const markers = createProcessMarkers(directory);
    expect(markers.remove('session_a')).toMatchObject({
      status: 'removed',
      holder: { owner: { pid: 4242 }, liveness: 'gone' },
    });
    expect(markers.remove('session_a')).toEqual({ status: 'absent' });
    expect(readdirSync(directory)).toEqual([]);
  });

  it('removes one whose holder is unknown only by force', () => {
    const directory = folder();
    const path = leaveProcessMarker(directory, 'session_a', {
      hostname: 'another-machine',
      bootId: 'its-boot',
    });
    const markers = createProcessMarkers(directory);
    expect(markers.remove('session_a')).toMatchObject({
      status: 'held',
      holder: { owner: { hostname: 'another-machine' }, liveness: 'unknown' },
    });
    expect(existsSync(path)).toBe(true);
    expect(markers.remove('session_a', { force: true })).toMatchObject({
      status: 'removed',
      holder: { owner: { hostname: 'another-machine' }, liveness: 'unknown' },
    });
    expect(existsSync(path)).toBe(false);
  });

  it('refuses one whose holder is alive even by force, and names the holder', () => {
    const directory = folder();
    const other = holdProcessMarker(directory, 'session_a', { pid: 4242 });
    cleanups.push(() => other.abandon());
    const markers = createProcessMarkers(directory);
    const mine = acquired(markers.acquire('session_b'));

    expect(markers.remove('session_a', { force: true })).toMatchObject({
      status: 'held',
      holder: { owner: { pid: 4242, hostname: hostname() }, self: false, liveness: 'alive' },
    });
    expect(markers.remove('session_b', { force: true })).toMatchObject({
      status: 'held',
      holder: { owner: { pid: process.pid }, self: true, liveness: 'alive' },
    });
    expect(existsSync(other.path)).toBe(true);
    expect(mine.holds()).toBe(true);

    // The holder ends without releasing, as a killed process does; now its marker is gone.
    other.abandon();
    expect(markers.remove('session_a')).toMatchObject({ status: 'removed' });
  });
});

describe('a lease', () => {
  const nonce = 'a-lease-nonce';

  it('is joined by whoever presents the nonce, and stands until both have let go: lender first', () => {
    const directory = folder();
    const markers = createProcessMarkers(directory);
    const lender = acquired(markers.acquire('session_a', { leaseDigest: sha256(nonce) }));
    const joined = createProcessMarkers(directory).join('session_a', nonce);
    if (joined.status !== 'acquired') throw new Error(`Expected to join, was ${joined.status}.`);
    const borrower = joined.handle;
    cleanups.push(() => borrower.release());

    lender.release();
    expect(lender.holds()).toBe(false);
    expect(borrower.holds()).toBe(true);
    expect(borrower.withGuard(() => 1)).toEqual({ status: 'ran', value: 1 });
    expect(markers.inspect('session_a')).toMatchObject({
      holder: { self: true, liveness: 'alive' },
    });
    expect(markers.acquire('session_a')).toMatchObject({ status: 'held' });

    borrower.release();
    expect(markers.inspect('session_a')).toEqual({ status: 'absent' });
  });

  it('stands until both have let go: borrower first', () => {
    const directory = folder();
    const markers = createProcessMarkers(directory);
    const lender = acquired(markers.acquire('session_a', { leaseDigest: sha256(nonce) }));
    const joined = markers.join('session_a', nonce);
    if (joined.status !== 'acquired') throw new Error(`Expected to join, was ${joined.status}.`);

    joined.handle.release();
    expect(lender.holds()).toBe(true);
    expect(markers.inspect('session_a')).toMatchObject({
      holder: { self: true, liveness: 'alive' },
    });

    lender.release();
    expect(markers.inspect('session_a')).toEqual({ status: 'absent' });
    expect(readdirSync(directory)).toEqual([]);
  });

  it('is not joined with another nonce, nor a marker that was not lent', () => {
    const directory = folder();
    const markers = createProcessMarkers(directory);
    const lender = acquired(markers.acquire('session_a', { leaseDigest: sha256(nonce) }));
    acquired(markers.acquire('session_b'));

    expect(markers.join('session_a', 'another-nonce')).toMatchObject({
      status: 'held',
      holder: { self: true, liveness: 'alive' },
    });
    expect(markers.join('session_b', nonce)).toMatchObject({ status: 'held' });
    expect(markers.join('session_c', nonce)).toEqual({ status: 'absent' });

    // The refused joins left nothing behind: the lender is still the last holder.
    lender.release();
    expect(markers.inspect('session_a')).toEqual({ status: 'absent' });
  });

  it('refuses a digest that is not a SHA-256 in lowercase hex', () => {
    const markers = createProcessMarkers(folder());
    expect(() => markers.acquire('session_a', { leaseDigest: 'ABC' })).toThrow(ProcessMarkerError);
  });
});

describe('the folder', () => {
  it.runIf(process.platform !== 'win32')(
    'is made owner-only on first use, and tightened when it already stands (POSIX modes)',
    () => {
      const directory = folder();
      mkdirSync(directory, { mode: 0o755 });
      const markers = createProcessMarkers(directory);
      acquired(markers.acquire('session_a'));
      expect(statSync(directory).mode & 0o777).toBe(0o700);
      expect(statSync(markerPath(directory, 'session_a')).mode & 0o777).toBe(0o600);
    },
  );

  it('is left missing by a look or a removal, where nothing stands', () => {
    const directory = folder();
    const markers = createProcessMarkers(directory);
    expect(markers.inspect('session_a')).toEqual({ status: 'absent' });
    expect(markers.remove('session_a', { force: true })).toEqual({ status: 'absent' });
    expect(markers.join('session_a', 'nonce')).toEqual({ status: 'absent' });
    expect(existsSync(directory)).toBe(false);
  });

  it.runIf(process.platform !== 'win32')(
    'is refused when it is a symbolic link (creating one needs a privilege on Windows)',
    () => {
      const directory = folder();
      const target = join(directory, '..', 'target');
      mkdirSync(target);
      symlinkSync(target, directory);
      const markers = createProcessMarkers(directory);
      expect(() => markers.acquire('session_a')).toThrow(ProcessMarkerError);
      expect(() => markers.inspect('session_a')).toThrow(ProcessMarkerError);
      expect(readdirSync(target)).toEqual([]);
    },
  );

  it.each(['', '.hidden', 'a/b', '..', 'a b', 'x'.repeat(129)])(
    'refuses the name %j, which is not one safe path component',
    (name) => {
      const markers = createProcessMarkers(folder());
      expect(() => markers.acquire(name)).toThrow(ProcessMarkerError);
      expect(() => markers.inspect(name)).toThrow(ProcessMarkerError);
    },
  );

  it.runIf(process.platform === 'linux')(
    'can be a directory that is already open (Linux: through /proc/self/fd)',
    () => {
      const directory = folder();
      mkdirSync(directory, { recursive: true });
      const descriptor = openSync(directory, 'r');
      cleanups.push(() => closeSync(descriptor));
      const opened = createProcessMarkersInOpenDirectory(descriptor);
      const handle = acquired(opened.acquire('session_a'));
      expect(handle.holds()).toBe(true);
      expect(createProcessMarkers(directory).inspect('session_a')).toMatchObject({
        holder: { self: true, liveness: 'alive' },
      });
      handle.release();
      expect(readdirSync(directory)).toEqual([]);
    },
  );

  it.runIf(process.platform !== 'linux')(
    'cannot be an open directory descriptor here (only Linux names one by a path)',
    () => {
      expect(() => createProcessMarkersInOpenDirectory(0)).toThrow(ProcessMarkerError);
    },
  );
});
