import { createPosixLockFile, openPosixLockFile } from './posix-lock-file.js';
import { createWindowsLockFile, openWindowsLockFile } from './windows-lock-file.js';

import type { ILockFile } from './lock-file.js';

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
