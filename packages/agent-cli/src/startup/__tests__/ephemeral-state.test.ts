/**
 * The scratch directories a run keeps in the state root: the spill parent is made owner-only before a
 * store is built in it, and the next start removes what a process that died left behind — the one
 * thing no exit handler can do.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import {
  holdProcessScopedDirectory,
  leaveProcessScopedDirectory,
} from '@robota-sdk/agent-os/node-lock/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import {
  EPHEMERAL_CHECKPOINT_DIRECTORY_PREFIX,
  prepareSpillParentDirectory,
  sweepStaleEphemeralState,
} from '../ephemeral-state.js';

const roots: string[] = [];
let previousUmask: number;

beforeEach(() => {
  previousUmask = process.umask(0o022);
});

afterEach(() => {
  process.umask(previousUmask);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function runtimeWithState() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-ephemeral-state-')));
  roots.push(home);
  return createTestProductRuntime('test-product', { HOME: home });
}

describe('prepareSpillParentDirectory', () => {
  it('makes the spill parent inside the state root, and keeps one that is there', () => {
    const runtime = runtimeWithState();

    const spill = prepareSpillParentDirectory(runtime);

    expect(dirname(spill)).toBe(runtime.layout.userRoot);
    expect(statSync(spill).isDirectory()).toBe(true);
    expect(prepareSpillParentDirectory(runtime)).toBe(spill);
  });

  // Windows has no mode bits: the access list the user's profile inherits keeps others out.
  it.skipIf(process.platform === 'win32')(
    'makes the spill parent owner-only, and tightens one an older run left wider',
    () => {
      const runtime = runtimeWithState();
      const spill = runtime.layout.userPaths.spill;
      mkdirSync(spill, { recursive: true, mode: 0o755 });

      prepareSpillParentDirectory(runtime);

      expect(statSync(spill).mode & 0o777).toBe(0o700);
    },
  );
});

describe('sweepStaleEphemeralState', () => {
  it('removes what processes that ended left in every scratch parent, and keeps what a running one owns', () => {
    const runtime = runtimeWithState();
    const { spill, editor, ephemeralCheckpoints } = runtime.layout.userPaths;
    const editorPrefix = basename(runtime.vocabulary.editorTemporaryDirectoryPrefix);
    const scratch: readonly (readonly [string, string])[] = [
      [spill, 'agent-tool-results-'],
      [editor, editorPrefix],
      [ephemeralCheckpoints, EPHEMERAL_CHECKPOINT_DIRECTORY_PREFIX],
    ];
    const stale = scratch.map(([parent, prefix]) => leaveProcessScopedDirectory(parent, prefix));
    const live = scratch.map(([parent, prefix]) =>
      holdProcessScopedDirectory(parent, prefix, {}, 'live01'),
    );

    try {
      sweepStaleEphemeralState(runtime);
    } finally {
      for (const held of live) held.abandon();
    }

    for (const directory of stale) expect(existsSync(directory), directory).toBe(false);
    for (const { path } of live) expect(existsSync(path), path).toBe(true);
  });

  it('starts cleanly in a state root that has none of them yet', () => {
    const runtime = runtimeWithState();

    expect(() => sweepStaleEphemeralState(runtime)).not.toThrow();
    // A sweep only removes; it never creates the state root for a run that has none.
    expect(existsSync(runtime.layout.userRoot)).toBe(false);
  });
});
