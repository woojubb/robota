import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RefusedError } from '../../kernel/refused.js';
import { createLockWaits } from '../../../testing/lock-waits.js';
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
const NO_MODES = 'Windows files carry no permission bits';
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
    flushed.calls = 0;
    files.write('ideas.json', '{}\n');
    expect(flushed.calls).toBe(posix ? 2 : 1);
  });

  it('makes a file only when there is none, and leaves the one that is there alone', () => {
    const files = createStateFiles(join(root, 'port'));
    flushed.calls = 0;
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
    flushed.calls = 0;
    files.append('log.txt', 'one\n');
    files.append('log.txt', 'two\n');
    expect(files.read('log.txt')).toBe('one\ntwo\n');
    expect(flushed.calls).toBe(posix ? 3 : 2);
  });

  it('has flushed the folder when an append made the file, and not when it only added to it', () => {
    const files = createStateFiles(join(root, 'wiki'));
    flushed.calls = 0;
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

  it('removes a link that points to nothing, as the name it is', () => {
    const files = createStateFiles(join(root, 'links'));
    symlinkSync(join(root, 'nowhere'), join(root, 'links', 'recovery'), 'junction');
    expect(files.inspect('recovery')?.kind).toBe('other');
    files.remove('recovery');
    expect(files.inspect('recovery')).toBeUndefined();
  });

  it('keeps a copy private to the owner even when its source is not', ({ skip }) => {
    skip(!posix, NO_MODES);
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

  it('keeps its files private to the owner', ({ skip }) => {
    skip(!posix, NO_MODES);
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

  it('gives a folder inside it', () => {
    const files = createStateFiles(join(root, 'wiki'));
    const pages = files.folder('pages');
    pages.write('a.json', '{}\n');
    expect(files.folder('pages').read('a.json')).toBe('{}\n');
    expect(pages.path).toBe(join(root, 'wiki', 'pages'));
  });

  it('makes a folder that already existed private to the owner', ({ skip }) => {
    skip(!posix, NO_MODES);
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

describe('what the folder knows of its names', () => {
  it('says whether a name is there, and what it is', () => {
    const files = createStateFiles(join(root, 'facts'));
    files.write('a.json', '{}');
    mkdirSync(join(root, 'facts', 'inside'));
    expect(files.exists('a.json')).toBe(true);
    expect(files.exists('missing')).toBe(false);
    expect(files.inspect('a.json')).toEqual({ kind: 'file', ownerOnly: true });
    expect(files.inspect('inside')?.kind).toBe('folder');
    expect(files.inspect('missing')).toBeUndefined();
    expect(files.inspect()?.kind).toBe('folder');
  });

  it('sees a file another user could read as not owner-only', ({ skip }) => {
    skip(!posix, NO_MODES);
    const files = createStateFiles(join(root, 'facts'));
    files.write('a.json', '{}');
    chmodSync(join(root, 'facts', 'a.json'), 0o644);
    expect(files.inspect('a.json')).toEqual({ kind: 'file', ownerOnly: false });
  });
});

describe('a folder made when it is first written to', () => {
  it('is not there until a write, and reads as empty before it', () => {
    const lazy = createStateFiles(join(root, 'lazy', 'inner'), { lazy: true });
    expect(existsSync(join(root, 'lazy'))).toBe(false);
    expect(lazy.list()).toEqual([]);
    expect(lazy.read('a.json')).toBeUndefined();
    expect(lazy.exists('a.json')).toBe(false);
    expect(lazy.inspect()).toBeUndefined();
    lazy.write('a.json', '{}');
    expect(lazy.read('a.json')).toBe('{}');
  });

  it('is made private to the owner, and one that already existed keeps its mode', ({ skip }) => {
    skip(!posix, NO_MODES);
    mkdirSync(join(root, 'old'), { mode: 0o755 });
    chmodSync(join(root, 'old'), 0o755);
    createStateFiles(join(root, 'lazy', 'inner'), { lazy: true }).write('a.json', '{}');
    expect(statSync(join(root, 'lazy', 'inner')).mode & 0o777).toBe(0o700);
    createStateFiles(join(root, 'old'), { lazy: true }).write('a.json', '{}');
    expect(statSync(join(root, 'old')).mode & 0o777).toBe(0o755);
  });

  it('is made by the host as a lazy folder, and by ensure without waiting for a write', () => {
    const host = createNodeHost(root);
    const lazy = host.lazyFiles('cases', 'outbox');
    expect(existsSync(join(root, 'cases'))).toBe(false);
    lazy.ensure();
    expect(existsSync(join(root, 'cases', 'outbox'))).toBe(true);
  });

  it('has flushed every folder it made into its parent', () => {
    createStateFiles(join(root, 'a', 'b', 'c'));
    expect(flushed.calls).toBe(posix ? 3 : 0);
  });
});

describe('the operations a recovery relies on', () => {
  it('renames and flushes the folder, so the new name is what a crash leaves', () => {
    const files = createStateFiles(join(root, 'marks'));
    files.write('recovery.json', '{}');
    flushed.calls = 0;
    files.rename('recovery.json', 'commit.json');
    expect(files.exists('recovery.json')).toBe(false);
    expect(files.read('commit.json')).toBe('{}');
    expect(flushed.calls).toBe(posix ? 1 : 0);
  });

  it('writes a file and the folder to the disk again, and the folder alone without a name', () => {
    const files = createStateFiles(join(root, 'again'));
    files.write('a.json', '{}');
    flushed.calls = 0;
    files.flush('a.json');
    expect(flushed.calls).toBe(posix ? 2 : 1);
    flushed.calls = 0;
    files.flush();
    expect(flushed.calls).toBe(posix ? 1 : 0);
    expect(() => files.flush('missing.json')).toThrow();
  });

  it('removes a folder only when it is empty, and leaves an absent or a full one alone', () => {
    const files = createStateFiles(join(root, 'tree'));
    mkdirSync(join(root, 'tree', 'empty'));
    mkdirSync(join(root, 'tree', 'full'));
    writeFileSync(join(root, 'tree', 'full', 'a.json'), '{}');
    files.removeEmptyFolder('empty');
    files.removeEmptyFolder('full');
    files.removeEmptyFolder('absent');
    expect(files.exists('empty')).toBe(false);
    expect(files.exists('full')).toBe(true);
  });

  it('moves a folder that stands where a file belongs aside, with its contents', () => {
    const files = createStateFiles(join(root, 'damaged'));
    mkdirSync(join(root, 'damaged', 'binding.json'));
    writeFileSync(join(root, 'damaged', 'binding.json', 'inside'), 'x');
    files.retireFolder('binding.json');
    files.retireFolder('binding.json');
    files.write('plain.json', '{}');
    files.retireFolder('plain.json');
    expect(files.read('plain.json')).toBe('{}');
    expect(files.list().filter((name) => name.startsWith('binding.json.damaged-'))).toHaveLength(1);
    expect(files.exists('binding.json')).toBe(false);
  });

  it('writes over a folder in the way only when asked to move it aside', () => {
    const files = createStateFiles(join(root, 'damaged'));
    mkdirSync(join(root, 'damaged', 'binding.json'));
    expect(() => files.write('binding.json', '{}')).toThrow();
    files.write('binding.json', '{}', { retireFolder: true });
    expect(files.read('binding.json')).toBe('{}');
    expect(files.list().some((name) => name.startsWith('binding.json.damaged-'))).toBe(true);
    expect(files.list().some((name) => name.endsWith('.tmp'))).toBe(false);
  });

  it('runs the work of a lock one at a time and lets go of it afterwards', async () => {
    const waits = createLockWaits();
    const files = createStateFiles(join(root, 'locked'), { sleep: waits.sleep });
    const locked = files.lock('write', 'The example', (reason) => new RefusedError(reason));
    const order: string[] = [];
    waits.hold();
    let second: Promise<void> | undefined;
    await locked(async () => {
      order.push('first in');
      second = locked(async () => {
        order.push('second in');
      });
      await waits.askedBy(second);
      order.push('first out');
    });
    waits.release();
    await second;
    expect(order).toEqual(['first in', 'first out', 'second in']);
    expect(files.locks()).toEqual([]);
  });
});

describe('what a settings scope keeps beside its own folder', () => {
  it('finds the folder it stands in by its real place, and the name it has there', () => {
    const files = createStateFiles(join(root, 'scope'));
    const beside = files.neighbours();
    expect(beside.name).toBe('scope');
    expect(beside.files.path).toBe(dirname(realpathSync(join(root, 'scope'))));
    beside.files.write('.scope-recovery.json', '{}');
    expect(existsSync(join(root, '.scope-recovery.json'))).toBe(true);
  });

  it('follows a link only when asked to', () => {
    mkdirSync(join(root, 'real'));
    symlinkSync(join(root, 'real'), join(root, 'link'), 'junction');
    const files = createStateFiles(root, { tighten: false });
    expect(files.inspect('link')?.kind).toBe('other');
    expect(files.inspect('link', { follow: true })?.kind).toBe('folder');
    expect(files.inspect('missing', { follow: true })).toBeUndefined();
  });

  it('says when it cannot be written in, with the error of the system', () => {
    const files = createStateFiles(join(root, 'open'));
    expect(() => files.checkWritable()).not.toThrow();
    expect(() => createStateFiles(join(root, 'absent'), { lazy: true }).checkWritable()).toThrow(
      expect.objectContaining({ code: 'ENOENT' }),
    );
  });

  it('removes a name and everything under it, and does nothing for a name that is not there', () => {
    const files = createStateFiles(join(root, 'tree'));
    mkdirSync(join(root, 'tree', 'connector', 'nested'), { recursive: true });
    writeFileSync(join(root, 'tree', 'connector', 'nested', 'a.json'), '{}');
    flushed.calls = 0;
    files.removeTree('connector');
    expect(files.exists('connector')).toBe(false);
    expect(flushed.calls).toBe(posix ? 1 : 0);
    files.removeTree('connector');
    expect(flushed.calls).toBe(posix ? 1 : 0);
  });

  it('takes a lock without waiting, keeps it from a second taker and lets it go', () => {
    const files = createStateFiles(join(root, 'locks'));
    const refuse = (reason: string) => new RefusedError(reason);
    const first = files.tryLock('a', refuse);
    expect(first).toBeDefined();
    expect(files.tryLock('a', refuse)).toBeUndefined();
    expect(files.lockWasLeft('a')).toBe(false);
    expect(files.locks()).toEqual(['a']);
    first?.release();
    expect(files.locks()).toEqual([]);
  });

  it('keeps its locks in a folder of their own, which a lazy folder makes only for the first of them', () => {
    const files = createStateFiles(join(root, 'later'), { lazy: true });
    const refuse = (reason: string) => new RefusedError(reason);
    expect(files.locks()).toEqual([]);
    expect(existsSync(join(root, 'later'))).toBe(false);
    const held = files.tryLock('a', refuse);
    expect(existsSync(join(root, 'later', '.locks', 'a.owner'))).toBe(true);
    if (posix) expect(statSync(join(root, 'later', '.locks')).mode & 0o777).toBe(0o700);
    held?.release();
  });

  it.skipIf(!posix)('writes the name of a held lock and the folder above it to the disk', () => {
    const files = createStateFiles(join(root, 'marks'));
    const refuse = (reason: string) => new RefusedError(reason);
    const held = files.tryLock('m', refuse);
    expect(held).toBeDefined();
    flushed.calls = 0;
    files.flushLocks();
    expect(flushed.calls).toBe(2);
    held?.release();
  });

  it('waits for a lock with its own words and its own number of tries', async () => {
    const waited: number[] = [];
    const files = createStateFiles(join(root, 'wording'), {
      sleep: async (ms) => {
        waited.push(ms);
      },
    });
    const refuse = (reason: string) => new RefusedError(reason);
    const held = files.tryLock('w', refuse);
    const locked = files.lockWith('w', {
      busy: 'Custom words for busy',
      unavailable: 'Custom words for unavailable',
      refuse,
      attempts: 2,
    });
    await expect(locked(async () => 'never')).rejects.toThrow('Custom words for busy');
    expect(waited).toEqual([50, 50]);
    held?.release();
    await expect(locked(async () => 'ran')).resolves.toBe('ran');
  });

  it('says with its own words that a lock cannot be made', async () => {
    const files = createStateFiles(join(root, 'unmakeable'));
    // A file stands where the folder of the locks belongs.
    writeFileSync(join(root, 'unmakeable', '.locks'), '');
    const refuse = (reason: string) => new RefusedError(reason);
    expect(() => files.tryLock('w', refuse)).toThrow('The lock cannot be made');
    const locked = files.lockWith('w', {
      busy: 'Custom words for busy',
      unavailable: 'Custom words for unavailable',
      refuse,
      attempts: 2,
    });
    await expect(locked(async () => 'never')).rejects.toThrow('Custom words for unavailable');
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

  it('gives the state directory itself without changing its mode', ({ skip }) => {
    skip(!posix, NO_MODES);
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
