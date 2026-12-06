/**
 * A checked durable save flushes the record before it replaces the old one and the places it lives
 * in afterwards, and says so when any step of that cannot be confirmed.
 *
 * A healthy disk never shows a failed flush or rename, and a power cut cannot be observed from a
 * test, so the steps are observed through the file system calls the store makes and failures are
 * injected into them.
 */

import { OwnerOnlyWriteUnconfirmedError } from '@robota-sdk/agent-core/node';
import { createTestArtifactSealer } from '@robota-sdk/agent-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({
  opened: new Map<number, string>(),
  onFsync: undefined as ((path: string) => void) | undefined,
  onRename: undefined as ((from: string, to: string) => void) | undefined,
}));

vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('fs')>('fs');
  return {
    ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      const descriptor = actual.openSync(...args);
      io.opened.set(descriptor, String(args[0]));
      return descriptor;
    },
    fsyncSync: (descriptor: number) => {
      const path = io.opened.get(descriptor);
      if (path !== undefined) io.onFsync?.(path);
      actual.fsyncSync(descriptor);
    },
    renameSync: (from: string, to: string) => {
      io.onRename?.(String(from), String(to));
      actual.renameSync(from, to);
    },
  };
});

import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NodeSessionStore } from '../session-store.js';

import type { IInteractiveSessionRecord } from '@robota-sdk/agent-interface/session';

const recordAt = (updatedAt: string): IInteractiveSessionRecord => ({
  id: 'mech',
  cwd: '/tmp',
  createdAt: '2026-07-04T00:00:00.000Z',
  updatedAt,
  messages: [],
});

const previous = recordAt('2026-07-04T00:00:00.000Z');
const snapshot = recordAt('2026-07-04T01:00:00.000Z');

function scratch(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), 'agent-store-durable-')));
}

/** What the store flushed and renamed for this record, in order; the writer markers are left out. */
function observe(baseDir: string): string[] {
  const finalPath = join(baseDir, 'mech.json');
  const observed: string[] = [];
  io.onFsync = (path) => {
    if (path.startsWith(finalPath + '.')) observed.push('record flush');
    else if (!path.startsWith(join(baseDir, 'claims'))) observed.push(`directory flush ${path}`);
  };
  io.onRename = (_from, to) => {
    if (to === finalPath) observed.push('rename');
  };
  return observed;
}

const modes = [
  ['plain', 'plain'],
  ['sealed', { sealer: createTestArtifactSealer() }],
] as const;

describe.skipIf(process.platform === 'win32')('NodeSessionStore.saveDurable', () => {
  beforeEach(() => {
    io.opened.clear();
    io.onFsync = undefined;
    io.onRename = undefined;
  });

  describe.each(modes)('%s store', (_name, sealing) => {
    it('flushes the record before the rename and the directory after it; save does neither', () => {
      const baseDir = scratch();
      const store = new NodeSessionStore(baseDir, { sealing });
      const claim = store.claim('mech', { fresh: true });
      try {
        const observed = observe(baseDir);
        store.save(previous, { claim });
        expect(observed).toEqual(['rename']);

        observed.length = 0;
        store.saveDurable(snapshot, { claim });
        expect(observed.slice(-3)).toEqual([
          'record flush',
          'rename',
          `directory flush ${baseDir}`,
        ]);
        expect(store.load('mech')).toMatchObject({ status: 'valid', record: snapshot });
      } finally {
        claim.release();
        rmSync(baseDir, { recursive: true, force: true });
      }
    });

    it('reports a record flush failure and leaves the previous record in place', () => {
      const baseDir = scratch();
      const store = new NodeSessionStore(baseDir, { sealing });
      const claim = store.claim('mech', { fresh: true });
      try {
        store.save(previous, { claim });
        io.onFsync = (path) => {
          if (path.startsWith(join(baseDir, 'mech.json.'))) {
            throw Object.assign(new Error('injected flush failure'), { code: 'EIO' });
          }
        };
        expect(() => store.saveDurable(snapshot, { claim })).toThrow(/injected flush failure/);
        expect(store.load('mech')).toMatchObject({ status: 'valid', record: previous });
        expect(readdirSync(baseDir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
      } finally {
        claim.release();
        rmSync(baseDir, { recursive: true, force: true });
      }
    });

    it('reports a failed rename and leaves the previous record in place', () => {
      const baseDir = scratch();
      const store = new NodeSessionStore(baseDir, { sealing });
      const claim = store.claim('mech', { fresh: true });
      try {
        store.save(previous, { claim });
        io.onRename = (_from, to) => {
          if (to === join(baseDir, 'mech.json')) {
            throw Object.assign(new Error('injected rename failure'), { code: 'EIO' });
          }
        };
        expect(() => store.saveDurable(snapshot, { claim })).toThrow(/injected rename failure/);
        expect(store.load('mech')).toMatchObject({ status: 'valid', record: previous });
      } finally {
        claim.release();
        rmSync(baseDir, { recursive: true, force: true });
      }
    });

    it('reports a failed directory flush as unconfirmed, with the new record already in place', () => {
      const baseDir = scratch();
      const store = new NodeSessionStore(baseDir, { sealing });
      const claim = store.claim('mech', { fresh: true });
      try {
        store.save(previous, { claim });
        io.onFsync = (path) => {
          if (path === baseDir) {
            throw Object.assign(new Error('injected flush failure'), { code: 'ENOTSUP' });
          }
        };
        expect(() => store.saveDurable(snapshot, { claim })).toThrow(
          OwnerOnlyWriteUnconfirmedError,
        );
        expect(store.load('mech')).toMatchObject({ status: 'valid', record: snapshot });
      } finally {
        claim.release();
        rmSync(baseDir, { recursive: true, force: true });
      }
    });
  });

  it('flushes the directories this save created, outermost first', () => {
    const root = scratch();
    const baseDir = join(root, 'nested', 'sessions');
    const store = new NodeSessionStore(baseDir, { sealing: 'plain' });
    try {
      const observed = observe(baseDir);
      store.saveDurable(snapshot);
      expect(observed.indexOf(`directory flush ${root}`)).toBeGreaterThanOrEqual(0);
      expect(observed.indexOf(`directory flush ${root}`)).toBeLessThan(
        observed.indexOf(`directory flush ${join(root, 'nested')}`),
      );
      expect(observed.at(-1)).toBe(`directory flush ${baseDir}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('flushes the record directory entry that an earlier plain save created unflushed', () => {
    const root = scratch();
    const baseDir = join(root, 'sessions');
    const store = new NodeSessionStore(baseDir, { sealing: 'plain' });
    try {
      store.save(previous);
      const observed = observe(baseDir);
      store.saveDurable(snapshot);
      expect(observed).toContain(`directory flush ${root}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
