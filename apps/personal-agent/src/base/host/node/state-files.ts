/**
 * The state directory on a real disk. Every change reaches the disk before it returns: a file is
 * written whole beside its name, flushed, renamed over it, and the folder is flushed too, so a crash or
 * a power cut leaves the old file or the new one.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { PROCESS_MARKER_SUFFIX, createProcessMarkers } from '@robota-sdk/agent-os/node-lock';

import { createSharedLock } from './shared-lock.js';

import type { IFileFacts, IHeldLock, IHost, IStateFiles, TDigest, TSleep } from '../host.js';

/** The folder inside a state folder that holds its locks, one file for each. */
export const LOCK_FOLDER = '.locks';

function syncDirectory(path: string): void {
  if (process.platform === 'win32') return;
  const directory = openSync(path, 'r');
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}

function plain(name: string): string {
  if (
    name === '' ||
    name === '.' ||
    name === '..' ||
    name !== basename(name) ||
    name.includes('\\')
  )
    throw new Error('Invalid state file name');
  return name;
}

function isPrivate(metadata: { readonly uid: number; readonly mode: number }): boolean {
  return (
    process.platform === 'win32' ||
    ((metadata.mode & 0o077) === 0 &&
      (process.getuid === undefined || metadata.uid === process.getuid()))
  );
}

const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;

export interface IStateFilesOptions {
  /** Make the folder only when something is first written to it. */
  readonly lazy?: boolean;
  /**
   * Tighten a folder that already exists to owner-only. On by default, and off for a lazy folder and for
   * the state directory itself, whose mode the start-up check decides.
   */
  readonly tighten?: boolean;
  /** How a wait for one of the locks passes, here and in the folders reached from here; real time when absent. */
  readonly sleep?: TSleep;
}

/**
 * The files of one folder, made owner-only when it does not exist, with every folder it had to make
 * flushed into its parent.
 */
export function createStateFiles(path: string, options: IStateFilesOptions = {}): IStateFiles {
  const lazy = options.lazy ?? false;
  const tighten = options.tighten ?? !lazy;
  const { sleep } = options;
  const ensure = (): void => {
    const made: string[] = [];
    for (let at = path; !existsSync(at); at = dirname(at)) made.push(at);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    for (const folder of made) syncDirectory(dirname(folder));
    if (tighten && process.platform !== 'win32') chmodSync(path, 0o700);
  };
  if (!lazy) ensure();
  const prepare = lazy ? ensure : (): void => undefined;
  const at = (name: string): string => join(path, plain(name));
  const flushFile = (file: string): void => {
    const descriptor = openSync(file, process.platform === 'win32' ? 'r+' : 'r');
    try {
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  };
  const retire = (name: string): void => {
    try {
      if (!lstatSync(at(name)).isDirectory()) return;
      renameSync(at(name), `${at(name)}.damaged-${randomUUID()}`);
      syncDirectory(path);
    } catch (error) {
      if (codeOf(error) !== 'ENOENT') throw error;
    }
  };
  const temporaryOf = (target: string): string => `${target}.${process.pid}.${randomUUID()}.tmp`;
  const lockFolder = join(path, LOCK_FOLDER);
  const markers = createProcessMarkers(lockFolder);
  /** The lock of that name for this agent, or `undefined` while another holds it or may hold it. */
  const take = (name: string): IHeldLock | undefined => {
    prepare();
    const taken = markers.acquire(plain(name));
    return taken.status === 'acquired' ? taken.handle : undefined;
  };
  const writeWhole = (temporary: string, text: string): void => {
    const file = openSync(temporary, 'wx', 0o600);
    try {
      writeFileSync(file, text);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
  };
  return {
    path,
    pathOf: at,
    ensure,
    read: (name, limitBytes) => {
      if (!existsSync(at(name))) return undefined;
      if (limitBytes !== undefined) {
        const file = statSync(at(name));
        if (!file.isFile() || file.size > limitBytes) return undefined;
      }
      return readFileSync(at(name), 'utf8');
    },
    exists: (name) => existsSync(at(name)),
    inspect: (name, inspectOptions): IFileFacts | undefined => {
      try {
        const target = name === undefined ? path : at(name);
        const metadata = inspectOptions?.follow === true ? statSync(target) : lstatSync(target);
        return {
          kind: metadata.isFile() ? 'file' : metadata.isDirectory() ? 'folder' : 'other',
          ownerOnly: isPrivate(metadata),
        };
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return undefined;
        throw error;
      }
    },
    write: (name, text, writeOptions) => {
      prepare();
      const target = at(name);
      const temporary = temporaryOf(target);
      try {
        writeWhole(temporary, text);
        if (writeOptions?.retireFolder === true) retire(name);
        renameSync(temporary, target);
        syncDirectory(path);
      } finally {
        rmSync(temporary, { force: true });
      }
    },
    create: (name, text) => {
      prepare();
      const target = at(name);
      const temporary = temporaryOf(target);
      try {
        writeWhole(temporary, text);
        try {
          linkSync(temporary, target);
        } catch (error) {
          if (codeOf(error) === 'EEXIST') return false;
          throw error;
        }
        syncDirectory(path);
        return true;
      } finally {
        rmSync(temporary, { force: true });
      }
    },
    append: (name, text) => {
      prepare();
      const made = !existsSync(at(name));
      const file = openSync(at(name), 'a', 0o600);
      try {
        writeFileSync(file, text);
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
      // A file that did not exist is in the folder's entries only once the folder is flushed too.
      if (made) syncDirectory(path);
    },
    remove: (name) => {
      // The name itself, not what a link points to: a link to nothing is still a name to remove.
      try {
        lstatSync(at(name));
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return;
        throw error;
      }
      rmSync(at(name), { force: true });
      syncDirectory(path);
    },
    list: () => {
      try {
        return readdirSync(path);
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return [];
        throw error;
      }
    },
    folder: (name, folderOptions) =>
      createStateFiles(at(name), { sleep, lazy: folderOptions?.lazy === true }),
    copy: (from, to) => {
      prepare();
      const target = at(to);
      const temporary = temporaryOf(target);
      try {
        copyFileSync(at(from), temporary);
        chmodSync(temporary, 0o600);
        const file = openSync(temporary, 'r+');
        try {
          fsyncSync(file);
        } finally {
          closeSync(file);
        }
        renameSync(temporary, target);
        syncDirectory(path);
      } finally {
        rmSync(temporary, { force: true });
      }
    },
    rename: (from, to) => {
      renameSync(at(from), at(to));
      syncDirectory(path);
    },
    flush: (name) => {
      if (name !== undefined) flushFile(at(name));
      syncDirectory(path);
    },
    removeEmptyFolder: (name) => {
      try {
        rmdirSync(at(name));
        syncDirectory(path);
      } catch (error) {
        const code = codeOf(error);
        if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST') throw error;
      }
    },
    retireFolder: retire,
    checkWritable: () => accessSync(path, constants.W_OK),
    removeTree: (name) => {
      try {
        lstatSync(at(name));
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return;
        throw error;
      }
      rmSync(at(name), { recursive: true, force: true });
      syncDirectory(path);
    },
    neighbours: () => {
      const real = realpathSync(path);
      return {
        files: createStateFiles(dirname(real), { sleep, tighten: false }),
        name: basename(real),
      };
    },
    lock: (name, subject, refuse) =>
      createSharedLock(() => take(name), {
        busy: `${subject} is busy; stop all agents and follow the case-request recovery instructions in the Personal Agent guide`,
        unavailable: `${subject} cannot be locked`,
        refuse,
        attempts: 100,
        sleep,
      }),
    lockWith: (name, lockOptions) => createSharedLock(() => take(name), { ...lockOptions, sleep }),
    tryLock: (name, refuse) => {
      try {
        return take(name);
      } catch {
        throw refuse('The lock cannot be made');
      }
    },
    flushLocks: () => {
      // A lock's own file is flushed before it is given its name; what is left is that name.
      syncDirectory(lockFolder);
      syncDirectory(path);
    },
    locks: () => {
      try {
        return readdirSync(lockFolder)
          .filter((entry) => entry.endsWith(PROCESS_MARKER_SUFFIX))
          .map((entry) => entry.slice(0, -PROCESS_MARKER_SUFFIX.length));
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return [];
        throw error;
      }
    },
    lockWasLeft: (name) => {
      const standing = markers.inspect(plain(name));
      return standing.status === 'held' && standing.holder.liveness === 'gone';
    },
    removeLock: (name, refuse) => {
      if (markers.remove(plain(name)).status === 'held') throw refuse('The lock is still held');
    },
  };
}

export const sha256: TDigest = (text) => createHash('sha256').update(text).digest('hex');

/** This machine, with the state directory it was given. */
export function createNodeHost(
  stateDirectory: string,
  options: Pick<IStateFilesOptions, 'sleep'> = {},
): IHost {
  return {
    files: (...segments) =>
      createStateFiles(join(stateDirectory, ...segments), {
        ...options,
        tighten: segments.length > 0,
      }),
    lazyFiles: (...segments) =>
      createStateFiles(join(stateDirectory, ...segments), { ...options, lazy: true }),
    digest: sha256,
  };
}
