/**
 * A keychain has no create-if-absent. The backend choice, identity creation and mesh each need a
 * single writer, even while a slow operation or a sleeping machine keeps it from making progress.
 */
import { dirname } from 'node:path';

import { ensureOwnerOnlyDirectory } from '@robota-sdk/agent-core/node';

import { tryHoldStoreLock } from '../product/store-lock.js';
import { CredentialStoreError } from './credential-store-error.js';

export interface IExclusiveFileLockOptions {
  readonly timeoutMs?: number;
  readonly pollMs?: number;
  /** Called once if the marker is removed or replaced while this process still holds it. */
  readonly onLost?: () => void;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_POLL_MS = 25;
const CHECK_PATH_MS = 10_000;

export interface IHeldFileLock {
  release(): void;
}

/** The waiter's limit ends only its own wait. It never decides the owner has gone. */
export async function holdExclusiveFileLock(
  path: string,
  options: IExclusiveFileLockOptions = {},
): Promise<IHeldFileLock> {
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  ensureOwnerOnlyDirectory(dirname(path));
  for (;;) {
    let lock;
    try {
      lock = tryHoldStoreLock(path);
    } catch {
      throw new CredentialStoreError(`lock ${path} could not be created`);
    }
    if (lock !== undefined) {
      const { onLost } = options;
      if (!onLost) return lock;
      // The mesh is long-lived. Detect a path removed by hand without writing a heartbeat.
      const check = setInterval(() => {
        if (lock.holds()) return;
        release();
        onLost();
      }, CHECK_PATH_MS);
      check.unref();
      const release = (): void => {
        clearInterval(check);
        lock.release();
      };
      return { release };
    }
    if (Date.now() >= deadline) {
      throw new CredentialStoreError(`timed out waiting for lock ${path}`);
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/** Run `critical` while no other holder of `path`, in this process or another, runs. */
export async function withExclusiveFileLock<T>(
  path: string,
  critical: () => Promise<T>,
  options: IExclusiveFileLockOptions = {},
): Promise<T> {
  const lock = await holdExclusiveFileLock(path, options);
  try {
    return await critical();
  } finally {
    lock.release();
  }
}
