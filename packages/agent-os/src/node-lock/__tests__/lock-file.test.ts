import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { createLockFile, openLockFile } from '../host-lock-file.js';

import type { ILockFile } from '../lock-file.js';

const roots: string[] = [];
const files: ILockFile[] = [];
afterEach(() => {
  for (const file of files.splice(0)) file.close();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

function directory(): string {
  const root = mkdtempSync(join(tmpdir(), 'lock-file-'));
  roots.push(root);
  return root;
}

function create(path: string): ILockFile {
  const file = createLockFile(path);
  files.push(file);
  return file;
}

function open(path: string): ILockFile {
  const file = openLockFile(path);
  if (typeof file === 'string') throw new Error(`Expected a file at ${path}, found it ${file}.`);
  files.push(file);
  return file;
}

it('refuses a second open of one file in the same process, as it would another process', () => {
  const path = join(directory(), 'file');
  const holder = create(path);
  expect(holder.tryLock('shared')).toBe(true);
  const second = open(path);
  expect(second.tryLock('exclusive')).toBe(false);
  expect(second.tryLock('shared')).toBe(true);
});

it('keeps the lock when the file is linked, unlinked and renamed', () => {
  const root = directory();
  const holder = create(join(root, 'first'));
  expect(holder.tryLock('shared')).toBe(true);
  linkSync(join(root, 'first'), join(root, 'second'));
  unlinkSync(join(root, 'first'));
  expect(open(join(root, 'second')).tryLock('exclusive')).toBe(false);
  renameSync(join(root, 'second'), join(root, 'third'));
  expect(open(join(root, 'third')).tryLock('exclusive')).toBe(false);
  expect(holder.isAt(join(root, 'third'))).toBe(true);
});

it('converts a shared lock to an exclusive one only for the last holder', () => {
  const path = join(directory(), 'file');
  const first = create(path);
  const second = open(path);
  expect(first.tryLock('shared')).toBe(true);
  expect(second.tryLock('shared')).toBe(true);
  // Refused, and the platforms differ in whether `first` still holds its shared lock afterwards.
  expect(first.tryLock('exclusive')).toBe(false);
  second.close();
  expect(first.tryLock('exclusive')).toBe(true);
  expect(open(path).tryLock('shared')).toBe(false);
});

it('drops the lock when the file is closed', () => {
  const path = join(directory(), 'file');
  const holder = create(path);
  expect(holder.tryLock('exclusive')).toBe(true);
  const other = open(path);
  expect(other.tryLock('shared')).toBe(false);
  holder.close();
  holder.close();
  expect(other.tryLock('exclusive')).toBe(true);
});

it('grants the lock of a file the path no longer names, and tells that it does not', () => {
  const path = join(directory(), 'file');
  create(path).close();
  // The opener of a marker stands here when another process removes it and publishes its own.
  const opened = open(path);
  unlinkSync(path);
  const replacement = create(path);
  expect(replacement.tryLock('shared')).toBe(true);
  expect(opened.tryLock('exclusive')).toBe(true);
  expect(opened.isAt(path)).toBe(false);
  expect(replacement.isAt(path)).toBe(true);
  expect(opened.identity).not.toBe(replacement.identity);
  expect(opened.device).toBe(replacement.device);
});

it('reads back what was written, through another open of the file', () => {
  const path = join(directory(), 'file');
  const written = create(path);
  written.write(Buffer.from('{"pid":'));
  written.write(Buffer.from('1}'));
  const reader = open(path);
  expect(reader.read(64).toString('utf8')).toBe('{"pid":1}');
  expect(reader.read(4).toString('utf8')).toBe('{"pi');
  expect(reader.identity).toBe(written.identity);
});

it('creates only a file that is not there yet', () => {
  const path = join(directory(), 'file');
  writeFileSync(path, 'standing');
  expect(() => createLockFile(path)).toThrow();
});

it('answers absent for nothing and obstructed for a directory', () => {
  const root = directory();
  expect(openLockFile(join(root, 'missing'))).toBe('absent');
  mkdirSync(join(root, 'folder'));
  expect(openLockFile(join(root, 'folder'))).toBe('obstructed');
});
