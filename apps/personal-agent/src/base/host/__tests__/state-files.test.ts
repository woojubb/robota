import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNodeHost, createStateFiles } from '../node/state-files.js';

// Every change must reach the disk before it returns: count the flushes the real file system is asked for.
const flushed = vi.hoisted(() => ({ calls: 0 }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    fsyncSync: (descriptor: number) => {
      flushed.calls += 1;
      return actual.fsyncSync(descriptor);
    },
  };
});

const posix = process.platform !== 'win32';
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'state-files-'));
  flushed.calls = 0;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the files of a state folder', () => {
  it('reads what was written, and says nothing when there is no such file', () => {
    const files = createStateFiles(join(root, 'ideas'));
    expect(files.read('ideas.json')).toBeUndefined();
    files.write('ideas.json', '{"a":1}\n');
    expect(files.read('ideas.json')).toBe('{"a":1}\n');
    files.write('ideas.json', '{"b":2}\n');
    expect(files.read('ideas.json')).toBe('{"b":2}\n');
  });

  it('has written a file to the disk when the write returns: the file, then the folder', () => {
    const files = createStateFiles(join(root, 'ideas'));
    files.write('ideas.json', '{}\n');
    expect(flushed.calls).toBe(posix ? 2 : 1);
  });

  it('makes a file only when there is none, and leaves the one that is there alone', () => {
    const files = createStateFiles(join(root, 'port'));
    expect(files.create('gui-port', '4000\n')).toBe(true);
    expect(flushed.calls).toBe(posix ? 2 : 1);
    expect(files.create('gui-port', '5000\n')).toBe(false);
    expect(files.read('gui-port')).toBe('4000\n');
    expect([...files.list()]).toEqual(['gui-port']);
  });

  it('names a file by its path for words shown to the person', () => {
    const files = createStateFiles(join(root, 'delivery'));
    expect(files.pathOf('settings.json')).toBe(join(root, 'delivery', 'settings.json'));
  });

  it('has written an appended line to the disk when the append returns', () => {
    const files = createStateFiles(join(root, 'wiki'));
    files.append('log.txt', 'one\n');
    files.append('log.txt', 'two\n');
    expect(files.read('log.txt')).toBe('one\ntwo\n');
    expect(flushed.calls).toBe(posix ? 3 : 2);
  });

  it('has flushed the folder when an append made the file, and not when it only added to it', () => {
    const files = createStateFiles(join(root, 'wiki'));
    files.append('log.txt', 'one\n');
    expect(flushed.calls).toBe(posix ? 2 : 1);
    files.append('log.txt', 'two\n');
    expect(flushed.calls).toBe(posix ? 3 : 2);
  });

  it('has flushed the folder when a removal returns, and does nothing for a file that is not there', () => {
    const files = createStateFiles(join(root, 'wiki'));
    files.write('page.json', '{}');
    flushed.calls = 0;
    files.remove('page.json');
    expect(files.list()).toEqual([]);
    expect(flushed.calls).toBe(posix ? 1 : 0);
    files.remove('page.json');
    expect(flushed.calls).toBe(posix ? 1 : 0);
  });

  it('keeps a copy private to the owner even when its source is not', () => {
    if (!posix) return;
    const files = createStateFiles(join(root, 'tasks'));
    files.write('records.json', '[1]\n');
    chmodSync(join(root, 'tasks', 'records.json'), 0o644);
    files.copy('records.json', 'records.json.copy');
    expect(statSync(join(root, 'tasks', 'records.json.copy')).mode & 0o777).toBe(0o600);
  });

  it('has written a copy to the disk when the copy returns', () => {
    const files = createStateFiles(join(root, 'tasks'));
    files.write('records.json', '[1]\n');
    flushed.calls = 0;
    files.copy('records.json', 'records.json.copy');
    expect(files.read('records.json.copy')).toBe('[1]\n');
    expect(flushed.calls).toBe(posix ? 2 : 1);
  });

  it('reads a file that is too large, or is not a regular file, as no file when a limit is given', () => {
    const files = createStateFiles(join(root, 'limits'));
    files.write('small.json', '[]');
    files.write('large.json', 'x'.repeat(100));
    mkdirSync(join(root, 'limits', 'folder.json'));
    expect(files.read('small.json', 10)).toBe('[]');
    expect(files.read('large.json', 10)).toBeUndefined();
    expect(files.read('folder.json', 10)).toBeUndefined();
    expect(files.read('missing.json', 10)).toBeUndefined();
    expect(files.read('large.json')).toHaveLength(100);
  });

  it('keeps its files private to the owner', () => {
    if (!posix) return;
    const files = createStateFiles(join(root, 'private'));
    files.write('a.json', '{}\n');
    expect(statSync(join(root, 'private')).mode & 0o777).toBe(0o700);
    expect(statSync(join(root, 'private', 'a.json')).mode & 0o777).toBe(0o600);
  });

  it('lists the files, and removes one without complaint when it is not there', () => {
    const files = createStateFiles(join(root, 'sync'));
    files.write('a.json', '1');
    files.write('b.json', '2');
    expect([...files.list()].sort()).toEqual(['a.json', 'b.json']);
    files.remove('a.json');
    files.remove('a.json');
    expect([...files.list()]).toEqual(['b.json']);
  });

  it('leaves no half-written file behind when the write cannot be completed', () => {
    const files = createStateFiles(join(root, 'broken'));
    mkdirSync(join(root, 'broken', 'target.json', 'inside'), { recursive: true });
    expect(() => files.write('target.json', '{}\n')).toThrow();
    expect(files.list()).toEqual(['target.json']);
  });

  it('keeps the source and leaves nothing behind when a copy cannot be completed', () => {
    const files = createStateFiles(join(root, 'kept'));
    files.write('a.json', 'old');
    mkdirSync(join(root, 'kept', 'b.json', 'inside'), { recursive: true });
    expect(() => files.copy('a.json', 'b.json')).toThrow();
    expect(files.read('a.json')).toBe('old');
    expect([...files.list()].sort()).toEqual(['a.json', 'b.json']);
  });

  it('gives a folder inside it, owner-only, and tightens one that already existed', () => {
    const files = createStateFiles(join(root, 'wiki'));
    const pages = files.folder('pages');
    pages.write('a.json', '{}\n');
    expect(files.folder('pages').read('a.json')).toBe('{}\n');
    expect(pages.path).toBe(join(root, 'wiki', 'pages'));
    if (!posix) return;
    mkdirSync(join(root, 'loose'), { mode: 0o755 });
    chmodSync(join(root, 'loose'), 0o755);
    createStateFiles(join(root, 'loose'));
    expect(statSync(join(root, 'loose')).mode & 0o777).toBe(0o700);
  });

  it('accepts only plain file names, so a name can never leave its folder', () => {
    const files = createStateFiles(join(root, 'names'));
    for (const name of ['', '.', '..', '../escape.json', 'a/b.json', 'a\\b.json'])
      expect(() => files.write(name, 'x')).toThrow('Invalid state file name');
    expect(() => files.read('../escape.json')).toThrow('Invalid state file name');
  });
});

describe('this machine as the host', () => {
  it('gives each folder inside the state directory, creating it', () => {
    const host = createNodeHost(root);
    const files = host.files('tasks', 'offers');
    expect(files.path).toBe(join(root, 'tasks', 'offers'));
    files.write('a.json', '{}\n');
    expect(host.files('tasks', 'offers').read('a.json')).toBe('{}\n');
  });

  it('gives the state directory itself without changing its mode', () => {
    if (!posix) return;
    mkdirSync(join(root, 'state'), { mode: 0o755 });
    chmodSync(join(root, 'state'), 0o755);
    createNodeHost(join(root, 'state')).files();
    expect(statSync(join(root, 'state')).mode & 0o777).toBe(0o755);
  });

  it('digests a text with SHA-256', () => {
    expect(createNodeHost(root).digest('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
