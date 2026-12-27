import { lstatSync, mkdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';

import { createProcessMarkers, PROCESS_MARKER_SUFFIX } from '@robota-sdk/agent-os/node-lock';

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
      // allow-fallback: another writer may have acquired its marker already.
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
