/**
 * The markers of one folder, by name: `<folder>/<name>.owner`. The folder holds only markers and the
 * temporary files they are published from, so it must be one its host keeps for this purpose.
 */

import { createHash } from 'node:crypto';
import { fstatSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  holderFound,
  holderKeptTaking,
  isLeaseDigest,
  joinMarker,
  lookAtMarker,
  publishMarker,
  removeFreeMarker,
} from './marker-file.js';
import { ensureOwnerOnlyDirectory } from './owner-only-directory.js';

import type {
  IProcessMarkerAcquireOptions,
  IProcessMarkerRemoveOptions,
  IProcessMarkers,
  TProcessMarkerAcquireResult,
  TProcessMarkerJoinResult,
  TProcessMarkerRemoveResult,
  TProcessMarkerState,
} from './process-marker-types.js';

/** What a marker's file name ends with; nothing else in the folder is a marker. */
export const PROCESS_MARKER_SUFFIX = '.owner';
/** A name is one path component: letters, digits, dot, underscore or hyphen, starting with a letter or digit. */
const MARKER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
/** Look, remove and publish again at most this often before answering with what stands. */
const MAX_ATTEMPTS = 8;

/** Raised for a name that is not one path component, or a marker folder that is not a real one. */
export class ProcessMarkerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProcessMarkerError';
  }
}

class FolderProcessMarkers implements IProcessMarkers {
  readonly #directory: string;
  #prepared: boolean;

  constructor(directory: string, prepared: boolean) {
    this.#directory = directory;
    this.#prepared = prepared;
  }

  acquire(name: string, options: IProcessMarkerAcquireOptions = {}): TProcessMarkerAcquireResult {
    const { leaseDigest } = options;
    if (leaseDigest !== undefined && !isLeaseDigest(leaseDigest)) {
      throw new ProcessMarkerError('A lease digest is the SHA-256 of the nonce, in lowercase hex.');
    }
    const path = this.#markerPath(name, true);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      // Looked at before anything is written: a refusal creates no file, however often it is asked.
      const look = lookAtMarker(path);
      if (look.state === 'free' && look.holder.liveness === 'gone') {
        removeFreeMarker(path, look.file);
      } else if (look.state !== 'absent') {
        return { status: 'held', holder: holderFound(look) };
      }
      // Nothing stands there now. Another publisher may still be first, and then the look starts over.
      const handle = publishMarker(path, leaseDigest);
      if (handle !== undefined) return { status: 'acquired', handle };
    }
    // Each time nothing stood there another publisher was first: the name is in use, not unreadable.
    return { status: 'held', holder: holderKeptTaking() };
  }

  join(name: string, nonce: string): TProcessMarkerJoinResult {
    const path = this.#markerPath(name);
    const joined = joinMarker(path, createHash('sha256').update(nonce, 'utf8').digest('hex'));
    if (joined.state === 'joined') return { status: 'acquired', handle: joined.handle };
    return joined.state === 'absent' ? { status: 'absent' } : this.inspect(name);
  }

  inspect(name: string): TProcessMarkerState {
    const look = lookAtMarker(this.#markerPath(name));
    return look.state === 'absent'
      ? { status: 'absent' }
      : { status: 'held', holder: holderFound(look) };
  }

  remove(name: string, options: IProcessMarkerRemoveOptions = {}): TProcessMarkerRemoveResult {
    const path = this.#markerPath(name);
    const look = lookAtMarker(path);
    if (look.state === 'absent') return { status: 'absent' };
    const removable = look.holder.liveness === 'gone' || options.force === true;
    if (look.state !== 'free' || !removable) return { status: 'held', holder: holderFound(look) };
    removeFreeMarker(path, look.file);
    return { status: 'removed', holder: look.holder };
  }

  /**
   * The marker path for `name`. The folder is checked not to be a link before anything is read from
   * it, and an operation that publishes (`create`) makes it owner-only on first use; one that only
   * looks or removes leaves a missing folder missing, where nothing stands.
   */
  #markerPath(name: string, create = false): string {
    if (typeof name !== 'string' || !MARKER_NAME.test(name)) {
      throw new ProcessMarkerError(
        'A marker name is one path component of letters, digits, dot, underscore or hyphen.',
      );
    }
    if (!this.#prepared) {
      const standing = lstatSync(this.#directory, { throwIfNoEntry: false });
      if (standing?.isSymbolicLink() === true) {
        throw new ProcessMarkerError('The marker folder is a symbolic link.');
      }
      if (standing !== undefined || create) {
        ensureOwnerOnlyDirectory(this.#directory);
        this.#prepared = true;
      }
    }
    return join(this.#directory, `${name}${PROCESS_MARKER_SUFFIX}`);
  }
}

/** The markers kept in `directory`, which is created owner-only on first use. */
export function createProcessMarkers(directory: string): IProcessMarkers {
  return new FolderProcessMarkers(resolve(directory), false);
}

/**
 * Markers relative to a directory descriptor that is already open, on Linux. The caller keeps the
 * descriptor open until every handle has been released, and answers for what the directory is.
 */
export function createProcessMarkersInOpenDirectory(descriptor: number): IProcessMarkers {
  if (process.platform !== 'linux' || !Number.isInteger(descriptor) || descriptor < 0) {
    throw new ProcessMarkerError('An open marker folder requires a Linux directory descriptor.');
  }
  if (!fstatSync(descriptor).isDirectory()) {
    throw new ProcessMarkerError('The opened marker target must be a directory.');
  }
  return new FolderProcessMarkers(`/proc/self/fd/${descriptor}`, true);
}
