/**
 * A marker: a file its owner keeps locked for as long as it owns. The kernel drops the lock when the
 * process ends, however it ends, so alive means locked and nothing is inferred from a pid.
 *
 * - A **hold** is a shared lock on the marker's file, kept on an open file until release. Every
 *   holder holds shared, so a lease is simply two holders.
 * - A **probe** is an exclusive lock attempt on the file at the path. It is refused exactly while
 *   anyone holds. Two probes can meet, so a refused probe is repeated for a moment before the answer
 *   is "held"; a real holder persists.
 * - A marker is **published** complete: the record goes to a file under another name, which is
 *   flushed, locked and then linked into place. `link` is refused when anything stands there, so two
 *   publishers cannot both win, and nobody ever sees a marker that is partial or unlocked.
 * - A marker is **removed** only under its exclusive lock, which nobody can take while anyone holds.
 * - After any lock is taken the path is checked to still name the locked file, and the look starts
 *   over when it does not: the file may have been removed and another published while it was opened.
 *
 * A free lock says its holder ended only where that lock would be held, so the record names the
 * kernel (its boot) and the mounted filesystem its lock lives on; {@link judgeFreeMarker} is the one
 * place those are read. Any program running as the same user can plant or remove these files: a
 * marker keeps cooperating processes apart and is never a trust anchor.
 */

import { randomBytes } from 'node:crypto';
import { linkSync, unlinkSync } from 'node:fs';

import { createLockFile, openLockFile } from './host-lock-file.js';
import { readMachineIdentity } from './machine-identity.js';

import type { ILockFile } from './lock-file.js';
import type {
  IProcessIdentity,
  IProcessMarkerHandle,
  IProcessMarkerHolder,
  TProcessMarkerGuardResult,
} from './process-marker-types.js';

/** A marker's record: who published it, and the digest of the nonce a borrower joins with. */
export interface IMarkerRecord extends IProcessIdentity {
  readonly leaseDigest?: string;
}

/** The largest record read; anything larger is not one. */
const MAX_RECORD_BYTES = 4096;
const MAX_FIELD_LENGTH = 256;
const SHA256_HEX = /^[0-9a-f]{64}$/u;
const TEXT_FIELDS = ['hostname', 'machineId', 'bootId', 'device'] as const;
/** A refused lock is asked for again this often, this far apart: about 20 ms in all. */
const LOCK_ATTEMPTS = 5;
const LOCK_PAUSE_MS = 5;
/** Each restart answers a change another process made in between; this many in a row is not expected. */
const MAX_LOOKS = 16;

const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));

/** Waits synchronously: every operation here is synchronous, as the stores that call it are. */
function sleepSync(ms: number): void {
  Atomics.wait(SLEEP_CELL, 0, 0, ms);
}

export function isLeaseDigest(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX.test(value);
}

/** The record `bytes` state, or undefined when they are not one. */
function parseMarkerRecord(bytes: Uint8Array): IMarkerRecord | undefined {
  if (bytes.length > MAX_RECORD_BYTES) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown;
  } catch {
    return undefined; // allow-fallback: bytes that are not a record name nobody, which is `unknown`.
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const fields = parsed as Record<string, unknown>;
  const { pid, leaseDigest } = fields;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return undefined;
  if (leaseDigest !== undefined && !isLeaseDigest(leaseDigest)) return undefined;
  const text: { -readonly [K in (typeof TEXT_FIELDS)[number]]?: string } = {};
  for (const key of TEXT_FIELDS) {
    const value = fields[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value === '' || value.length > MAX_FIELD_LENGTH) {
      return undefined;
    }
    text[key] = value;
  }
  const { device, ...machine } = text;
  if (device === undefined) return undefined;
  return { pid, ...machine, device, ...(leaseDigest === undefined ? {} : { leaseDigest }) };
}

/**
 * What a free lock says about the holder `record` names, seen here on a file of `device`.
 *
 * ```
 * sameMachine = host names equal and machine ids equal (an id only one side has is a mismatch)
 * sameKernel  = both state a boot id ? they are equal : sameMachine
 * free lock:  sameKernel  → same device ? gone : unknown
 *             sameMachine → gone
 *             otherwise   → unknown
 * ```
 *
 * On this kernel and filesystem the holder would hold the lock, so it is gone. On this kernel through
 * another filesystem its lock is not visible here. Another boot of this machine ended every process
 * of the one before. Anything else is another machine, which keeps its own locks.
 */
function judgeFreeMarker(record: IMarkerRecord, device: string): 'gone' | 'unknown' {
  const machine = readMachineIdentity();
  const sameMachine =
    record.hostname !== undefined &&
    record.hostname === machine.hostname &&
    record.machineId === machine.machineId;
  const sameKernel =
    record.bootId !== undefined && machine.bootId !== undefined
      ? record.bootId === machine.bootId
      : sameMachine;
  if (sameKernel) return record.device === device ? 'gone' : 'unknown';
  return sameMachine ? 'gone' : 'unknown';
}

/** How many open files this process holds on each marker file, by the file's identity. */
const heldByThisProcess = new Map<string, number>();

function countHold(file: ILockFile, change: 1 | -1): void {
  const count = (heldByThisProcess.get(file.identity) ?? 0) + change;
  if (count > 0) heldByThisProcess.set(file.identity, count);
  else heldByThisProcess.delete(file.identity);
}

/** Takes `kind` on `file`, asking again for a moment when refused. */
function lockSoon(file: ILockFile, kind: 'shared' | 'exclusive'): boolean {
  for (let attempt = 1; ; attempt += 1) {
    if (file.tryLock(kind)) return true;
    if (attempt === LOCK_ATTEMPTS) return false;
    sleepSync(LOCK_PAUSE_MS);
  }
}

function recordOf(file: ILockFile): IMarkerRecord | undefined {
  return parseMarkerRecord(file.read(MAX_RECORD_BYTES + 1));
}

/** A file this process created and holds, not yet named as a marker. */
export interface IUnpublishedMarker {
  readonly file: ILockFile;
  readonly temporaryPath: string;
}

/**
 * The record of this process (with `fields` over it) in a new file beside `path`, flushed and held
 * with a shared lock. Besides {@link publishMarker} only the testing entry calls it, to leave a marker
 * as another process or machine would.
 */
export function writeUnpublishedMarker(
  path: string,
  fields: Partial<IMarkerRecord> = {},
): IUnpublishedMarker {
  const temporaryPath = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const file = createLockFile(temporaryPath);
  try {
    const record = { pid: process.pid, ...readMachineIdentity(), device: file.device, ...fields };
    file.write(Buffer.from(JSON.stringify(record), 'utf8'));
    if (!file.tryLock('shared')) throw new Error('A new marker file could not be locked.');
    return { file, temporaryPath };
  } catch (error) {
    file.close();
    removeQuietly(temporaryPath);
    throw error;
  }
}

/** Links an unpublished marker into place at `path`; false, with the file closed, when something stands there. */
export function linkMarker(unpublished: IUnpublishedMarker, path: string): boolean {
  const { file, temporaryPath } = unpublished;
  try {
    linkSync(temporaryPath, path);
  } catch (error) {
    file.close();
    removeQuietly(temporaryPath);
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
  // The marker is complete and held; a temporary name left behind is never read as a marker.
  removeQuietly(temporaryPath);
  return true;
}

function removeQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // allow-fallback: a temporary name that cannot be removed names no marker.
  }
}

/** What one look found at a marker path. */
export type TMarkerLook =
  | { readonly state: 'absent' }
  /** Someone holds it, whatever its record names. */
  | { readonly state: 'held'; readonly holder: IProcessMarkerHolder }
  /** Nobody holds it, and this look holds its exclusive lock until it closes `file`. */
  | { readonly state: 'free'; readonly holder: IProcessMarkerHolder; readonly file: ILockFile }
  /** What stands there cannot be opened as a regular file. */
  | { readonly state: 'obstructed'; readonly holder: IProcessMarkerHolder };

const NOBODY_READABLE: IProcessMarkerHolder = { self: false, liveness: 'unknown' };

function ownerOf(record: IMarkerRecord | undefined): Pick<IProcessMarkerHolder, 'owner'> {
  if (record === undefined) return {};
  const { leaseDigest: _lease, ...owner } = record;
  return { owner };
}

/**
 * The holder of a name that kept being taken for as long as it was looked at or asked for: whoever
 * takes it and lets it go again is running, so the answer is alive and never the `unknown` of a
 * marker another machine left. `record` is the last one read there, if any was.
 */
export function holderKeptTaking(record?: IMarkerRecord): IProcessMarkerHolder {
  return { ...ownerOf(record), self: false, liveness: 'alive' };
}

/**
 * Probes the marker at `path`. A `free` answer leaves the exclusive lock with the caller, who may
 * remove the marker under it ({@link removeFreeMarker}) and must close the file either way.
 */
export function lookAtMarker(path: string): TMarkerLook {
  let replaced: IMarkerRecord | undefined;
  for (let look = 0; look < MAX_LOOKS; look += 1) {
    const file = openLockFile(path);
    if (file === 'absent') return { state: 'absent' };
    if (file === 'obstructed') return { state: 'obstructed', holder: NOBODY_READABLE };
    let keep = false;
    try {
      // A marker this process holds is held: its own open files say so, and the kernel is not asked.
      const self = heldByThisProcess.has(file.identity);
      const free = !self && lockSoon(file, 'exclusive');
      const record = recordOf(file);
      if (!file.isAt(path)) {
        replaced = record ?? replaced;
        continue;
      }
      if (!free) {
        return { state: 'held', holder: { ...ownerOf(record), self, liveness: 'alive' } };
      }
      const liveness = record === undefined ? 'unknown' : judgeFreeMarker(record, file.device);
      keep = true;
      return { state: 'free', holder: { ...ownerOf(record), self: false, liveness }, file };
    } finally {
      if (!keep) file.close();
    }
  }
  // Every file found there was replaced before it could be judged: the name is in use, not unreadable.
  return { state: 'held', holder: holderKeptTaking(replaced) };
}

/** Removes the marker a `free` look holds the exclusive lock of, and closes the look. */
export function removeFreeMarker(path: string, file: ILockFile): void {
  try {
    unlinkSync(path);
  } finally {
    file.close();
  }
}

/** The holder a look found, for an answer that changes nothing; a `free` look is closed. */
export function holderFound(look: Exclude<TMarkerLook, { state: 'absent' }>): IProcessMarkerHolder {
  if (look.state === 'free') look.file.close();
  return look.holder;
}

function handleOf(path: string, file: ILockFile): IProcessMarkerHandle {
  let released = false;
  countHold(file, 1);
  const holds = (): boolean => {
    if (released) return false;
    try {
      return file.isAt(path);
    } catch {
      return false; // allow-fallback: a marker that cannot be looked at is not shown to be this one's.
    }
  };
  return Object.freeze({
    holds,
    withGuard: <T>(operation: () => T): TProcessMarkerGuardResult<T> =>
      holds() ? { status: 'ran', value: operation() } : { status: 'lost' },
    release: (): void => {
      if (released) return;
      released = true;
      countHold(file, -1);
      try {
        // Granted only when no other holder remains: then the last one out removes the marker.
        if (file.tryLock('exclusive') && file.isAt(path)) unlinkSync(path);
      } catch {
        // allow-fallback: a marker that could not be removed is free, and the next acquire removes it.
      } finally {
        try {
          file.close();
        } catch {
          // allow-fallback: the kernel drops the lock with the process at the latest.
        }
      }
    },
  });
}

/**
 * Holds a new marker at `path` for this process: the handle, or undefined when something stands
 * there. `leaseDigest` goes into the record for a borrower to join by.
 */
export function publishMarker(
  path: string,
  leaseDigest?: string,
): IProcessMarkerHandle | undefined {
  const unpublished = writeUnpublishedMarker(
    path,
    leaseDigest === undefined ? {} : { leaseDigest },
  );
  return linkMarker(unpublished, path) ? handleOf(path, unpublished.file) : undefined;
}

/** What a join found: the borrower's handle, or what stands in its way. */
export type TMarkerJoin =
  | { readonly state: 'joined'; readonly handle: IProcessMarkerHandle }
  | { readonly state: 'absent' }
  /** A marker stands that does not carry the digest, or could not be joined just now. */
  | { readonly state: 'refused' };

/** Holds the standing marker at `path` beside its holders, when its record carries `leaseDigest`. */
export function joinMarker(path: string, leaseDigest: string): TMarkerJoin {
  for (let look = 0; look < MAX_LOOKS; look += 1) {
    const file = openLockFile(path);
    if (file === 'absent') return { state: 'absent' };
    if (file === 'obstructed') return { state: 'refused' };
    let keep = false;
    try {
      // Refused only while a probe or a removal passes with the exclusive lock.
      if (!lockSoon(file, 'shared') || !file.isAt(path)) continue;
      if (recordOf(file)?.leaseDigest !== leaseDigest) return { state: 'refused' };
      keep = true;
      return { state: 'joined', handle: handleOf(path, file) };
    } finally {
      if (!keep) file.close();
    }
  }
  return { state: 'refused' };
}
