import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RefusedError } from '../../kernel/refused.js';
import { tryDirectoryLock } from '../node/directory-lock.js';
import { createStateFiles } from '../node/state-files.js';

class AskedForRefusal extends RefusedError {}
const refuse = (reason: string): RefusedError => new AskedForRefusal(reason);

const posix = process.platform !== 'win32';
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'locks-'));
});
afterEach(() => {
  chmodSync(root, 0o700);
  rmSync(root, { recursive: true, force: true });
});

describe('the locks of the host', () => {
  // The directory lock itself is not available on Windows: its own suites fail there before and after.
  it.skipIf(!posix)('hands a held lock to nobody else until it is released', () => {
    const path = join(root, '.held.lock');
    const first = tryDirectoryLock(path, refuse);
    expect(first).toBeDefined();
    expect(tryDirectoryLock(path, refuse)).toBeUndefined();
    first?.release();
    const again = tryDirectoryLock(path, refuse);
    expect(again).toBeDefined();
    again?.release();
  });

  it.skipIf(!posix || process.getuid?.() === 0)(
    'raises the error of whoever asks when the lock folder cannot be made, whichever feature that is',
    async () => {
      mkdirSync(join(root, 'closed'));
      chmodSync(join(root, 'closed'), 0o500);
      const path = join(root, 'closed', '.write.lock');
      expect(() => tryDirectoryLock(path, refuse)).toThrow(AskedForRefusal);
      const locked = createStateFiles(join(root, 'closed'), { tighten: false }).lock(
        '.write.lock',
        'The example',
        refuse,
      );
      await expect(locked(async () => 'never')).rejects.toBeInstanceOf(AskedForRefusal);
    },
  );
});
