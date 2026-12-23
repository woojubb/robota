import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  writeSync,
} from 'node:fs';

import { tryFlock } from './posix-libc.js';

import type { BigIntStats } from 'node:fs';

import type { ILockFile } from './lock-file.js';

/**
 * Node sets close-on-exec on every descriptor it opens and Bun does not, so the flag is passed: a
 * child that inherited the descriptor would keep the lock after its parent ended. Node's constants
 * do not name the flag.
 */
const CLOSE_ON_EXEC =
  (constants as { readonly O_CLOEXEC?: number }).O_CLOEXEC ??
  (process.platform === 'darwin' ? 0x0100_0000 : 0x0008_0000);

class PosixLockFile implements ILockFile {
  readonly device: string;
  readonly identity: string;
  readonly #descriptor: number;
  #closed = false;

  constructor(descriptor: number, stat: BigIntStats) {
    this.#descriptor = descriptor;
    this.device = stat.dev.toString();
    this.identity = `${stat.dev}:${stat.ino}`;
  }

  tryLock(kind: 'shared' | 'exclusive'): boolean {
    return tryFlock(this.#descriptor, kind);
  }

  isAt(path: string): boolean {
    try {
      const stat = lstatSync(path, { bigint: true });
      return `${stat.dev}:${stat.ino}` === this.identity;
    } catch {
      return false; // allow-fallback: a path that cannot be looked at is not shown to name this file.
    }
  }

  read(limit: number): Buffer {
    const bytes = Buffer.alloc(limit);
    let length = 0;
    while (length < limit) {
      const read = readSync(this.#descriptor, bytes, length, limit - length, length);
      if (read === 0) break;
      length += read;
    }
    return bytes.subarray(0, length);
  }

  write(bytes: Uint8Array): void {
    let written = 0;
    while (written < bytes.length) {
      written += writeSync(this.#descriptor, bytes, written, bytes.length - written);
    }
    fsyncSync(this.#descriptor);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    closeSync(this.#descriptor);
  }
}

/** The open regular file as a lock file; anything else is closed and answered `obstructed`. */
function adopt(descriptor: number): ILockFile | 'obstructed' {
  let stat: BigIntStats;
  try {
    stat = fstatSync(descriptor, { bigint: true });
  } catch (error) {
    closeSync(descriptor);
    throw error;
  }
  if (stat.isFile()) return new PosixLockFile(descriptor, stat);
  closeSync(descriptor);
  return 'obstructed';
}

export function createPosixLockFile(path: string): ILockFile {
  const file = adopt(
    openSync(
      path,
      constants.O_RDWR |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW |
        CLOSE_ON_EXEC,
      0o600,
    ),
  );
  if (file === 'obstructed') throw new Error('A created lock file is not a regular file.');
  return file;
}

export function openPosixLockFile(path: string): ILockFile | 'absent' | 'obstructed' {
  let descriptor: number;
  try {
    // Opened for writing as well: over NFS an exclusive `flock` is a write lock, which needs it.
    descriptor = openSync(
      path,
      constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK | CLOSE_ON_EXEC,
    );
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'obstructed';
  }
  return adopt(descriptor);
}
