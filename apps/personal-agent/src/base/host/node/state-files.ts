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
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';

import type { IHost, IStateFiles } from '../host.js';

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

/** The files of one folder, created owner-only when it does not exist. */
export function createStateFiles(path: string): IStateFiles {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  // A folder that already existed keeps no looser mode than the one asked for.
  if (process.platform !== 'win32') chmodSync(path, 0o700);
  const at = (name: string): string => join(path, plain(name));
  return {
    path,
    read: (name) => (existsSync(at(name)) ? readFileSync(at(name), 'utf8') : undefined),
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
    append: (name, text) => {
      const file = openSync(at(name), 'a', 0o600);
      try {
        writeFileSync(file, text);
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
    },
    remove: (name) => rmSync(at(name), { force: true }),
    list: () => readdirSync(path),
    folder: (name) => createStateFiles(at(name)),
    copy: (from, to) => {
      const target = at(to);
      const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
      try {
        copyFileSync(at(from), temporary);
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

/** This machine, with the state directory it was given. */
export function createNodeHost(stateDirectory: string): IHost {
  return {
    files: (...segments) => createStateFiles(join(stateDirectory, ...segments)),
    digest: (text) => createHash('sha256').update(text).digest('hex'),
  };
}
