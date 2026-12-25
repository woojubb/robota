/**
 * A forced release never reaches a session that is being written on this machine: its marker's lock
 * is held, so the removal is refused and names the holder, whenever it is asked and by whichever
 * process. Nothing waits for a save to finish, because there is nothing a save could lose.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { writeOwnerOnlyFile } from '@robota-sdk/agent-core/node';
import { createTestArtifactSealer } from '@robota-sdk/agent-core/testing';
import { createProcessMarkers } from '@robota-sdk/agent-os/node-lock';
import { afterEach, describe, expect, it } from 'vitest';

import { NodeSessionStore } from '../session-store.js';
import { StoredSessionRecords } from '../stored-session-record.js';

import type { TProcessMarkerRemoveResult } from '@robota-sdk/agent-core';
import type { IInteractiveSessionRecord } from '@robota-sdk/agent-interface/session';

const ID = 'session_guard';
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function record(name: string): IInteractiveSessionRecord {
  return {
    id: ID,
    name,
    cwd: '/work',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    messages: [],
  };
}

/** A store over `root` whose replace of a record first runs `duringReplace`, as a save in flight. */
function storeWritingSlowly(
  root: string,
  sealing: ConstructorParameters<typeof StoredSessionRecords>[0],
  duringReplace: () => void,
): StoredSessionRecords {
  return new StoredSessionRecords(
    sealing,
    {
      load: () => ({ file: { kind: 'absent' }, unreadable: { status: 'missing' } }),
      current: () => ({ kind: 'absent' }),
      replace: (id, bytes) => {
        duringReplace();
        writeOwnerOnlyFile(join(root, `${id}.json`), bytes);
      },
    },
    createProcessMarkers(join(root, 'claims')),
  );
}

/**
 * The child is started inside a synchronous write, which the bound of the case cannot interrupt, so one
 * that hangs is ended here. The same length as that bound: it is no allowance for a slow start.
 */
const CHILD_HANG_BOUND_MS = 120_000;

describe('a forced release while a save replaces the record', () => {
  it('is refused to a second OS process, which is told who holds the session', () => {
    const root = mkdtempSync(join(tmpdir(), 'session-forced-release-'));
    roots.push(root);
    const script = [
      "import { createProcessMarkers } from '@robota-sdk/agent-os/node-lock';",
      `const removal = createProcessMarkers(process.argv[1]).remove(${JSON.stringify(ID)}, { force: true });`,
      'console.log(JSON.stringify(removal));',
    ].join('\n');
    let removal: TProcessMarkerRemoveResult | undefined;
    const store = storeWritingSlowly(root, 'plain', () => {
      const run = spawnSync(
        process.execPath,
        [
          '--conditions=source',
          '--import',
          'tsx',
          '--input-type=module',
          '-e',
          script,
          join(root, 'claims'),
        ],
        { cwd: import.meta.dirname, encoding: 'utf8', timeout: CHILD_HANG_BOUND_MS },
      );
      expect(run.status, run.stderr).toBe(0);
      removal = JSON.parse(run.stdout) as TProcessMarkerRemoveResult;
    });
    const claim = store.claim(ID, { fresh: true });
    try {
      store.save(record('first'), { claim });

      expect(removal).toMatchObject({
        status: 'held',
        holder: { owner: { pid: process.pid }, self: false, liveness: 'alive' },
      });
      expect(claim.holdsWriter?.()).toBe(true);
      expect(existsSync(join(root, `${ID}.json`))).toBe(true);
    } finally {
      claim.release();
    }
  });

  for (const sealed of [false, true]) {
    it(`is refused in this process too, and the ${sealed ? 'sealed' : 'plain'} record is the writer's`, () => {
      const root = mkdtempSync(join(tmpdir(), 'session-forced-release-'));
      roots.push(root);
      const sealing = sealed
        ? { sealer: createTestArtifactSealer({ key: Buffer.alloc(32, 7) }) }
        : 'plain';
      const breaker = createProcessMarkers(join(root, 'claims'));
      let removal: TProcessMarkerRemoveResult | undefined;
      const store = storeWritingSlowly(root, sealing, () => {
        removal = breaker.remove(ID, { force: true });
      });
      const claim = store.claim(ID, { fresh: true });

      store.save(record('current-writer'), { claim });

      expect(removal).toMatchObject({ status: 'held', holder: { self: true, liveness: 'alive' } });
      expect(breaker.inspect(ID)).toMatchObject({ status: 'held', holder: { liveness: 'alive' } });
      // Another store over the files still cannot take the id, and reads what the writer saved.
      const other = new NodeSessionStore(root, { sealing });
      expect(() => other.claim(ID)).toThrow(expect.objectContaining({ reason: 'has_writer' }));
      expect(other.load(ID)).toMatchObject({ status: 'valid', record: { name: 'current-writer' } });
      claim.release();
    });
  }
});
