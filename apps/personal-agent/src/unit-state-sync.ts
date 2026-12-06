/**
 * Making the whole state directory durable before the unit stops: every regular file is flushed, then
 * the directory that holds it, so a copy of the volume taken after the stop holds what the agent last
 * wrote.
 *
 * Symlinks are never followed and anything that is not a regular file or a directory (a socket, a
 * pipe, a device) is left alone. The browser's cache is skipped: it is rebuilt on demand and is the
 * one part of the state that is large and worth nothing. A flush that fails is an error naming the
 * path, never a skipped file.
 */
import { constants } from 'node:fs';
import { open, readdir, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';

/** Directories under the state directory that are not flushed. */
export const UNSYNCED_STATE_PATHS: readonly string[] = ['xdg/cache'];

export class StateSyncError extends Error {
  constructor(
    readonly path: string,
    cause: unknown,
  ) {
    super(`The state could not be made durable at ${path}: ${(cause as Error).message}`, { cause });
    this.name = 'StateSyncError';
  }
}

export interface IStateSyncSummary {
  readonly files: number;
  readonly directories: number;
}

/** An entry that appeared as a link or vanished between listing and opening needs no flush. */
const NOT_THERE = new Set(['ENOENT', 'ELOOP']);

async function flush(path: string, directory: boolean): Promise<boolean> {
  let handle;
  try {
    // No link is followed and a pipe that took a file's place cannot block the open.
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (NOT_THERE.has((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw new StateSyncError(path, error);
  }
  try {
    const kind = await handle.stat();
    if (directory ? !kind.isDirectory() : !kind.isFile()) return false;
    await handle.sync();
    return true;
  } catch (error) {
    throw new StateSyncError(path, error);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function syncStateDirectory(
  stateDir: string,
  skip: readonly string[] = UNSYNCED_STATE_PATHS,
): Promise<IStateSyncSummary> {
  const root = await realpath(stateDir).catch((error: unknown) => {
    throw new StateSyncError(stateDir, error);
  });
  const skipped = new Set(skip.map((path) => join(path)));
  let files = 0;
  let directories = 0;
  const walk = async (directory: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new StateSyncError(directory, error);
    }
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (skipped.has(relative(root, path))) continue;
        await walk(path);
      } else if (entry.isFile() && (await flush(path, false))) files += 1;
    }
    // After its entries: the flush of a directory covers the names created or removed in it.
    if (await flush(directory, true)) directories += 1;
  };
  await walk(root);
  return { files, directories };
}
