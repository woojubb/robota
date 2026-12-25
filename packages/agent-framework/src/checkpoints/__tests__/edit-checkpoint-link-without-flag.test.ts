/**
 * Windows has no `O_NOFOLLOW`. The state of an edit checkpoint refuses a file link there too, shown on
 * a system that can make one, with the flag taken away.
 */
import { readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { makeCanonicalTempDir } from '../../testing/canonical-temp-dir.js';
import { createDirectoryEditCheckpointState } from '../edit-checkpoint-state-storage.js';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, constants: { ...actual.constants, O_NOFOLLOW: undefined } };
});

let base: string;

beforeEach(() => {
  base = makeCanonicalTempDir('checkpoint-link-without-flag-');
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

// An ordinary Windows account cannot make a file link.
it.skipIf(process.platform === 'win32')('refuses a file link without the flag', () => {
  const root = join(base, 'state');
  const outside = join(base, 'outside.txt');
  writeFileSync(outside, 'outside content');
  const state = createDirectoryEditCheckpointState(root);
  symlinkSync(outside, join(root, 'link.txt'));
  symlinkSync(join(base, 'made-through-a-link.txt'), join(root, 'dangling.txt'));

  expect(() => state.readText('link.txt', 'test')).toThrow('does not follow links');
  expect(() => state.writeText('link.txt', 'overwritten', 'test')).toThrow('does not follow links');
  expect(() => state.writeText('dangling.txt', 'new', 'test')).toThrow('does not follow links');
  expect(readFileSync(outside, 'utf8')).toBe('outside content');
});
