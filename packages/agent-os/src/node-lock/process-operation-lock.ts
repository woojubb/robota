import { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { CLOSE_ON_EXEC, tryFlock } from './posix-libc.js';
import { tryWindowsOperationLock } from './windows-process-operation-lock.js';

/** A held OS lock; releasing it twice is harmless. */
export interface IProcessOperationLockHandle {
  release(): void;
}

/** Nonblocking exclusive operation locks for names in one host-owned directory. */
export interface IProcessOperationLock {
  tryAcquire(name: string): IProcessOperationLockHandle | undefined;
}

const VALID_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

function posixLock(path: string): IProcessOperationLockHandle | undefined {
  const descriptor = openSync(
    path,
    constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0) | CLOSE_ON_EXEC,
    0o600,
  );
  try {
    const opened = fstatSync(descriptor, { bigint: true });
    const pathStat = lstatSync(path, { bigint: true });
    if (
      !opened.isFile() ||
      opened.nlink !== 1n ||
      opened.dev !== pathStat.dev ||
      opened.ino !== pathStat.ino
    ) {
      throw new Error('The process operation lock is not a unique regular file.');
    }
    fchmodSync(descriptor, 0o600);
    if (!tryFlock(descriptor, 'exclusive')) {
      closeSync(descriptor);
      return undefined;
    }
    let released = false;
    return Object.freeze({
      release: (): void => {
        if (released) return;
        released = true;
        try {
          tryFlock(descriptor, 'unlock');
        } finally {
          closeSync(descriptor);
        }
      },
    });
  } catch (error) {
    closeSync(descriptor);
    throw error;
  }
}

/**
 * Creates a host lock whose file is never unlinked while this namespace is in use. The OS releases
 * the lock if its owner exits, including on a crash. A separate same-user program can still replace
 * the path on POSIX; this is cooperative coordination, not a same-user security boundary.
 */
export function createProcessOperationLock(directory: string): IProcessOperationLock {
  const root = resolve(directory);
  return Object.freeze({
    tryAcquire: (name: string): IProcessOperationLockHandle | undefined => {
      if (!VALID_NAME.test(name))
        throw new Error('A process operation lock name must be one safe path component.');
      const path = join(root, `${name}.guard`);
      if (process.platform === 'win32') {
        return tryWindowsOperationLock(path);
      }
      if (process.platform === 'darwin' || process.platform === 'linux') return posixLock(path);
      throw new Error('Process operation locking is unsupported on this platform.');
    },
  });
}
