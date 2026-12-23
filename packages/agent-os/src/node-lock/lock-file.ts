/**
 * A file kept open so the kernel holds a lock on it for this process: the one place the platforms
 * differ. POSIX locks with `flock` on a descriptor; Windows locks one byte past any content with
 * `LockFileEx` on a handle opened with full sharing, so reading the file is never refused. On both the
 * lock belongs to the open file and not to the process: two opens conflict in one process as between
 * two, the kernel drops the lock when the file is closed or its process ends, and a child process
 * never inherits the open file.
 */

import { createPosixLockFile, openPosixLockFile } from './posix-lock-file.js';
import { createWindowsLockFile, openWindowsLockFile } from './windows-lock-file.js';

export interface ILockFile {
  /** The mounted filesystem the file is on, as this open file states it. */
  readonly device: string;
  /** The file itself: equal for two opens of one file, and never reused while either is open. */
  readonly identity: string;
  /**
   * Takes the lock without waiting, converting one this file already holds; whether it was granted.
   * A refused conversion may leave the file with no lock at all, so a caller that is refused closes.
   */
  tryLock(kind: 'shared' | 'exclusive'): boolean;
  /** Whether `path` names this file now. */
  isAt(path: string): boolean;
  /** The first `limit` bytes of the file. */
  read(limit: number): Buffer;
  /** Appends `bytes` and flushes them to the device. */
  write(bytes: Uint8Array): void;
  /** Closes the file, which drops its lock. Idempotent. */
  close(): void;
}

function unsupported(): never {
  throw new Error('File locking is unsupported on this platform.');
}

/** Creates the file at `path`, which must not exist, readable by its owner alone. */
export function createLockFile(path: string): ILockFile {
  if (process.platform === 'win32') return createWindowsLockFile(path);
  if (process.platform === 'darwin' || process.platform === 'linux') {
    return createPosixLockFile(path);
  }
  return unsupported();
}

/**
 * Opens the file at `path`: `absent` when nothing is there, `obstructed` when what is there cannot be
 * opened as a regular file (a link, a directory, a file of another account).
 */
export function openLockFile(path: string): ILockFile | 'absent' | 'obstructed' {
  if (process.platform === 'win32') return openWindowsLockFile(path);
  if (process.platform === 'darwin' || process.platform === 'linux') return openPosixLockFile(path);
  return unsupported();
}
