import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, rmdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import {
  createProcessMarkers,
  createProcessOperationLock,
  PROCESS_MARKER_SUFFIX,
} from '@robota-sdk/agent-os/node-lock';

const WRITER = 'writer';

export interface IStoreLock {
  holds(): boolean;
  release(): void;
}

/**
 * Keep the old lock name occupied while writing, so older builds cannot enter beside us. An older
 * build used a file, or an empty directory for desktop authority. Neither proves its owner gone.
 * Only the held marker inside our directory answers that question, even after a crash.
 */
export function tryHoldStoreLock(path: string): IStoreLock | undefined {
  // The marker primitive creates its directory if missing. Serialize even the initial inspection
  // with removal, using a stable sibling guard whose file is never removed by a writer.
  const name = createHash('sha256').update(basename(path)).digest('hex');
  const guard = createProcessOperationLock(dirname(path)).tryAcquire(name);
  if (!guard) return undefined;
  let acquired = false;
  try {
    const lock = holdWriter(path);
    if (!lock) return undefined;
    acquired = true;
    return {
      holds: lock.holds,
      release() {
        try {
          lock.release();
        } finally {
          guard.release();
        }
      },
    };
  } finally {
    if (!acquired) guard.release();
  }
}

function holdWriter(path: string): IStoreLock | undefined {
  let created = false;
  try {
    mkdirSync(path, { mode: 0o700 });
    created = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const directory = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  if (!directory?.isDirectory()) return undefined;
  if (!created && !lstatSync(join(path, WRITER + PROCESS_MARKER_SUFFIX), { throwIfNoEntry: false })) {
    return undefined;
  }
  const sameDirectory = (): boolean => {
    const current = lstatSync(path, { throwIfNoEntry: false, bigint: true });
    return current?.dev === directory.dev && current.ino === directory.ino;
  };
  const removeEmpty = (): void => {
    try {
      if (sameDirectory()) rmdirSync(path);
    } catch {
      // allow-fallback: preserve any unrecognized content and let the next writer inspect it.
    }
  };
  let acquired;
  try {
    acquired = createProcessMarkers(path).acquire(WRITER);
  } catch (error) {
    if (created) removeEmpty();
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  if (acquired.status === 'held') return undefined;
  const { handle } = acquired;
  if (!sameDirectory()) {
    handle.release();
    return undefined;
  }
  return {
    holds: handle.holds,
    release() {
      const owned = handle.holds();
      handle.release();
      if (owned) removeEmpty();
    },
  };
}
