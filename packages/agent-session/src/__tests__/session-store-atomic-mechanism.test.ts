/**
 * Pins the atomic-write MECHANISM of SessionStore.save().
 *
 * The observable-behavior tests (session-store-atomic.test.ts) pass even with a direct
 * writeFileSync; this test asserts the crash-safe shape itself: bytes are written to a
 * same-directory temp path and moved into place with rename, never written to the final
 * path directly. The temp file is created exclusively (`wx`) and written through that
 * descriptor, so the path that is opened for writing is the one asserted here.
 */

import { OwnerOnlyWriteUnconfirmedError } from '@robota-sdk/agent-core/node';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({
  opened: new Map<number, string>(),
  onFsync: undefined as ((path: string) => void) | undefined,
  onRename: undefined as ((path: string) => void) | undefined,
}));

vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('fs')>('fs');
  return {
    ...actual,
    openSync: vi.fn((...args: Parameters<typeof actual.openSync>) => {
      const descriptor = actual.openSync(...args);
      io.opened.set(descriptor, String(args[0]));
      return descriptor;
    }),
    fsyncSync: (descriptor: number) => {
      const path = io.opened.get(descriptor);
      if (path !== undefined) io.onFsync?.(path);
      actual.fsyncSync(descriptor);
    },
    renameSync: vi.fn((from: string, to: string) => {
      actual.renameSync(from, to);
      io.onRename?.(String(to));
    }),
  };
});

import { mkdtempSync, openSync, renameSync, rmSync } from 'fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { NodeSessionStore } from '../session-store.js';

const recordAt = (updatedAt: string) => ({
  id: 'mech',
  cwd: '/tmp',
  createdAt: '2026-07-04T00:00:00.000Z',
  updatedAt,
  messages: [],
});

describe('SessionStore atomic write mechanism', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    io.opened.clear();
    io.onFsync = undefined;
    io.onRename = undefined;
  });
  it('save() writes to a same-directory temp path, then renames into place', () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'agent-store-mech-'));
    try {
      const store = new NodeSessionStore(baseDir, { sealing: 'plain' });
      const finalPath = join(baseDir, 'mech.json');

      store.save(recordAt('2026-07-04T00:00:00.000Z'));

      // Opened to be created (`wx`), as opposed to the plain reads that look at what is already there.
      const writtenPaths = vi
        .mocked(openSync)
        .mock.calls.filter((call) => call[1] === 'wx')
        .map((call) => String(call[0]));
      expect(writtenPaths).not.toContain(finalPath);

      // The writer marker the save holds is moved aside on its release, inside the claims directory.
      const renameCalls = vi
        .mocked(renameSync)
        .mock.calls.filter((call) => dirname(String(call[1])) === baseDir);
      expect(renameCalls.length).toBe(1);
      const [tempPath, renamedTo] = renameCalls[0].map(String);
      expect(writtenPaths).toContain(tempPath);
      expect(renamedTo).toBe(finalPath);
      // Same-directory temp file — rename across directories/devices is not atomic
      expect(dirname(tempPath)).toBe(baseDir);
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')(
    'flushes the record before renaming and the containing directory afterward only when requested',
    () => {
      const baseDir = mkdtempSync(join(tmpdir(), 'agent-store-durable-'));
      const store = new NodeSessionStore(baseDir, { sealing: 'plain' });
      const claim = store.claim('mech', { fresh: true });
      const finalPath = join(baseDir, 'mech.json');
      const observed: string[] = [];
      io.onFsync = (path) => {
        if (path === baseDir) observed.push('directory flush');
        if (path.startsWith(finalPath + '.')) observed.push('record flush');
      };
      io.onRename = (path) => {
        if (path === finalPath) observed.push('rename');
      };
      try {
        store.save(recordAt('2026-07-04T00:00:00.000Z'), { claim });
        expect(observed).toEqual(['rename']);

        observed.length = 0;
        const snapshot = recordAt('2026-07-04T01:00:00.000Z');
        store.saveDurable(snapshot, { claim });
        expect(observed).toEqual(['record flush', 'rename', 'directory flush']);
        expect(store.load('mech')).toMatchObject({ status: 'valid', record: snapshot });
      } finally {
        claim.release();
        rmSync(baseDir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32').each(['file', 'directory'] as const)(
    'reports a %s flush failure without confirming the snapshot',
    (failure) => {
      const baseDir = mkdtempSync(join(tmpdir(), 'agent-store-durable-'));
      const store = new NodeSessionStore(baseDir, { sealing: 'plain' });
      const claim = store.claim('mech', { fresh: true });
      const finalPath = join(baseDir, 'mech.json');
      const previous = recordAt('2026-07-04T00:00:00.000Z');
      const snapshot = recordAt('2026-07-04T01:00:00.000Z');
      try {
        store.save(previous, { claim });
        io.onFsync = (path) => {
          const fails = failure === 'file' ? path.startsWith(finalPath + '.') : path === baseDir;
          if (fails) {
            const code = failure === 'file' ? 'EIO' : 'ENOTSUP';
            throw Object.assign(new Error('injected flush failure'), { code });
          }
        };

        expect(() => store.saveDurable(snapshot, { claim })).toThrow(
          failure === 'file' ? /injected flush failure/ : OwnerOnlyWriteUnconfirmedError,
        );
        expect(store.load('mech')).toMatchObject({
          status: 'valid',
          record: failure === 'file' ? previous : snapshot,
        });
      } finally {
        claim.release();
        rmSync(baseDir, { recursive: true, force: true });
      }
    },
  );
});
