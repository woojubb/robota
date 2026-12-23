import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createStateFiles } from '../../base/host/node/state-files.js';
import { createCaseActionScope } from '../tool-scope.js';

// A flush that fails after a rename: the next flush the real file system is asked for throws once,
// after letting `passFirst` flushes through.
const armed = vi.hoisted(() => ({ failNext: false, passFirst: 0 }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    fsyncSync: (descriptor: number) => {
      if (armed.failNext && armed.passFirst === 0) {
        armed.failNext = false;
        throw Object.assign(new Error('flush failed'), { code: 'EIO' });
      }
      if (armed.failNext) armed.passFirst -= 1;
      return actual.fsyncSync(descriptor);
    },
  };
});

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'case-action-scope-flush-'));
});
afterEach(() => {
  armed.failNext = false;
  armed.passFirst = 0;
  rmSync(root, { recursive: true, force: true });
});

describe('a connection change whose marker is renamed but not yet flushed', () => {
  it.skipIf(process.platform === 'win32')(
    'is done when only the flush failed, so letting go of it renames nothing again',
    () => {
      const scope = createCaseActionScope(createStateFiles(join(root, 'scope')));
      const transition = scope.beginDisconnect('connector-mail');
      armed.failNext = true;
      expect(() => transition.complete()).toThrow('flush failed');
      expect(() => transition.release()).not.toThrow();
    },
  );

  it.skipIf(process.platform === 'win32')(
    'lets go of its mark once the file that says it is done stands, so the connector reopens without a restart',
    async () => {
      const scope = createCaseActionScope(createStateFiles(join(root, 'scope')));
      const transition = scope.beginDisconnect('connector-mail');
      // The file's own flush passes and it is given its name; the folder's flush after that fails.
      armed.failNext = true;
      armed.passFirst = 1;
      expect(() => transition.complete()).toThrow('flush failed');
      expect(armed.failNext).toBe(false);

      // A caller that is thrown at here does not let go itself; the next look at the connector settles.
      await scope.settleDisconnects('connector-mail');
      expect(scope.transitioning('connector-mail')).toBe(false);
    },
  );
});
