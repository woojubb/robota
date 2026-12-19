/**
 * The state directory on a real disk. Every change reaches the disk before it returns: a file is
 * written whole beside its name, flushed, renamed over it, and the folder is flushed too, so a crash or
 * a power cut leaves the old file or the new one.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';

import type { IHost, IStateFiles, TDigest } from '../host.js';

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

/**
 * The files of one folder, created owner-only when it does not exist. A folder that already existed is
 * tightened to owner-only too, except the state directory itself, whose mode the start-up check decides.
 */
export function createStateFiles(path: string, tighten = true): IStateFiles {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (tighten && process.platform !== 'win32') chmodSync(path, 0o700);
  const at = (name: string): string => join(path, plain(name));
  return {
    path,
    pathOf: at,
    read: (name, limitBytes) => {
      if (!existsSync(at(name))) return undefined;
      if (limitBytes !== undefined) {
        const file = statSync(at(name));
        if (!file.isFile() || file.size > limitBytes) return undefined;
      }
      return readFileSync(at(name), 'utf8');
    },
    write: (name, text) => {
      const target = at(name);
      const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
      try {
        const file = openSync(temporary, 'wx', 0o600);
        try {
          writeFileSync(file, text);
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
    create: (name, text) => {
      const target = at(name);
      const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
      try {
        const file = openSync(temporary, 'wx', 0o600);
        try {
          writeFileSync(file, text);
          fsyncSync(file);
        } finally {
          closeSync(file);
        }
        try {
          linkSync(temporary, target);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
          throw error;
        }
        syncDirectory(path);
        return true;
      } finally {
        rmSync(temporary, { force: true });
      }
    },
    append: (name, text) => {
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
      if (!existsSync(at(name))) return;
      rmSync(at(name), { force: true });
      syncDirectory(path);
    },
    list: () => readdirSync(path),
    folder: (name) => createStateFiles(at(name)),
    copy: (from, to) => {
      const target = at(to);
      const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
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
  };
}

export const sha256: TDigest = (text) => createHash('sha256').update(text).digest('hex');

/** This machine, with the state directory it was given. */
export function createNodeHost(stateDirectory: string): IHost {
  return {
    files: (...segments) =>
      createStateFiles(join(stateDirectory, ...segments), segments.length > 0),
    digest: sha256,
  };
}
