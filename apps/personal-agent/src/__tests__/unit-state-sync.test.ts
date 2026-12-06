/**
 * Making the state directory durable before a stop: every regular file and directory is flushed,
 * nothing is followed through a link, what is not a file is left alone, the browser's cache is
 * skipped, and a flush that cannot be done is an error naming its path.
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { StateSyncError, syncStateDirectory } from '../unit-state-sync.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      chmodSync(join(root, 'state', 'locked'), 0o700);
    } catch {
      // Not every test makes it.
    }
    rmSync(root, { recursive: true, force: true });
  }
});

/** A state directory and, beside it, something outside it that nothing may reach through a link. */
function scratch(): { root: string; state: string; outside: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'state-sync-')));
  roots.push(root);
  const state = join(root, 'state');
  const outside = join(root, 'outside');
  mkdirSync(state);
  mkdirSync(outside);
  writeFileSync(join(outside, 'secret.txt'), 'not part of the state');
  return { root, state, outside };
}

const asRoot = process.getuid?.() === 0;

// A directory is flushed by opening it, which only the platforms the unit runs on allow.
describe.skipIf(process.platform === 'win32')('syncing the state directory', () => {
  it('flushes every regular file and every directory, the root included', async () => {
    const { state } = scratch();
    mkdirSync(join(state, 'sessions', 'nested'), { recursive: true });
    writeFileSync(join(state, 'config.json'), '{}');
    writeFileSync(join(state, 'sessions', 'a.json'), '{}');
    writeFileSync(join(state, 'sessions', 'nested', 'b.json'), '{}');
    expect(await syncStateDirectory(state)).toEqual({ files: 3, directories: 3 });
  });

  it('follows no link and leaves a file outside the state alone', async () => {
    const { state, outside } = scratch();
    writeFileSync(join(state, 'real.json'), '{}');
    symlinkSync(outside, join(state, 'linked-directory'));
    symlinkSync(join(outside, 'secret.txt'), join(state, 'linked-file'));
    expect(await syncStateDirectory(state)).toEqual({ files: 1, directories: 1 });
  });

  it('reaches the state through a link to its root, which is the operator’s own', async () => {
    const { root, state } = scratch();
    writeFileSync(join(state, 'real.json'), '{}');
    symlinkSync(state, join(root, 'alias'));
    expect(await syncStateDirectory(join(root, 'alias'))).toEqual({ files: 1, directories: 1 });
  });

  it.skipIf(process.platform === 'win32')('leaves a pipe alone instead of opening it', async () => {
    const { state } = scratch();
    execFileSync('mkfifo', [join(state, 'pipe')]);
    writeFileSync(join(state, 'real.json'), '{}');
    expect(await syncStateDirectory(state)).toEqual({ files: 1, directories: 1 });
  });

  it('skips the browser cache and everything in it, and flushes the rest of the browser state', async () => {
    const { state } = scratch();
    mkdirSync(join(state, 'xdg', 'cache', 'chromium'), { recursive: true });
    mkdirSync(join(state, 'xdg', 'config'), { recursive: true });
    writeFileSync(join(state, 'xdg', 'cache', 'chromium', 'blob'), 'cache');
    writeFileSync(join(state, 'xdg', 'config', 'prefs'), 'prefs');
    // xdg, xdg/config and the root; the cache directory and its file are not counted.
    expect(await syncStateDirectory(state)).toEqual({ files: 1, directories: 3 });
  });

  it('names the state directory it could not reach', async () => {
    const { root } = scratch();
    const missing = join(root, 'missing');
    const error = await syncStateDirectory(missing).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(StateSyncError);
    expect((error as StateSyncError).path).toBe(missing);
  });

  it.skipIf(asRoot || process.platform === 'win32')(
    'fails, naming the file, when one cannot be flushed, and never skips it',
    async () => {
      const { state } = scratch();
      writeFileSync(join(state, 'fine.json'), '{}');
      const unreadable = join(state, 'unreadable.json');
      writeFileSync(unreadable, '{}');
      chmodSync(unreadable, 0o000);
      const error = await syncStateDirectory(state).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(StateSyncError);
      expect((error as StateSyncError).path).toBe(unreadable);
      expect((error as StateSyncError).message).toMatch(/EACCES/u);
    },
  );

  it.skipIf(asRoot || process.platform === 'win32')(
    'fails, naming the directory, when one cannot be read',
    async () => {
      const { state } = scratch();
      const locked = join(state, 'locked');
      mkdirSync(locked);
      writeFileSync(join(locked, 'inside.json'), '{}');
      chmodSync(locked, 0o000);
      const error = await syncStateDirectory(state).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(StateSyncError);
      expect((error as StateSyncError).path).toBe(locked);
    },
  );
});
