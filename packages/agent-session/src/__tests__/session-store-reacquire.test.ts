import { mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createTestArtifactSealer } from '@robota-sdk/agent-core/testing';
import { expect, it } from 'vitest';

import { NodeSessionStore } from '../session-store.js';

import type { IInteractiveSessionRecord } from '@robota-sdk/agent-interface/session';

function record(text: string): IInteractiveSessionRecord {
  return {
    id: 'session_a',
    cwd: '/work',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    messages: [
      {
        id: 'm-0',
        role: 'user',
        content: text,
        timestamp: new Date('2026-01-01T00:00:00.000Z'),
        state: 'complete',
      },
    ],
  };
}

it.each(['plain', 'sealed'] as const)(
  'refuses a stale %s save once its marker was removed from under it and the id claimed again',
  (mode) => {
    const root = mkdtempSync(join(tmpdir(), 'session-reacquire-'));
    const sealing = mode === 'plain' ? 'plain' : { sealer: createTestArtifactSealer() };
    try {
      const older = new NodeSessionStore(root, { sealing });
      const olderClaim = older.claim('session_a', { fresh: true });
      older.save(record('old'), { claim: olderClaim });
      // A marker a process holds is only ever removed from where its lock is not visible: by force,
      // on another machine that shares the files. The removal there is this unlink.
      unlinkSync(join(root, 'claims', 'session_a.owner'));

      const newer = new NodeSessionStore(root, { sealing });
      const newerClaim = newer.claim('session_a');
      newer.save(record('new'), { claim: newerClaim });
      expect(olderClaim.holdsWriter?.()).toBe(false);
      expect(() => older.save(record('stale'), { claim: olderClaim })).toThrow(
        expect.objectContaining({ code: 'SESSION_CLAIMED', reason: 'released' }),
      );
      // Letting the lost claim go leaves the marker of the writer that holds the id now.
      olderClaim.release();
      expect(newerClaim.holdsWriter?.()).toBe(true);
      expect(newer.hasWriter('session_a')).toBe(true);
      expect(newer.load('session_a')).toMatchObject({ status: 'valid', record: record('new') });
      newerClaim.release();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
