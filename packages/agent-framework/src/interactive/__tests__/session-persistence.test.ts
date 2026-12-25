import { mkdirSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAssistantMessage, createUserMessage } from '@robota-sdk/agent-core';
import { describe, expect, it, onTestFinished } from 'vitest';

import { createTrustedProjectSessionStoreFixture } from '../../testing/trusted-project-state-fixture.js';
import {
  listResumableSessionSummaries,
  resolveLatestSessionId,
  resolveSessionIdByIdOrName,
} from '../session-persistence.js';
import { loadedRecordOrMissing } from './session-load-helpers.js';

// Project mutation is Linux-only (stable root-anchored host); refused elsewhere.
describe.runIf(process.platform === 'linux')('session persistence facade', () => {
  it('creates a project-local session store and resolves resumable summaries', async () => {
    const cwd = await realpath(await mkdtemp(join(tmpdir(), 'agent-sdk-session-store-')));
    onTestFinished(() => rm(cwd, { recursive: true, force: true }));
    mkdirSync(join(cwd, '.agent'), { recursive: true });
    const store = await createTrustedProjectSessionStoreFixture(cwd);

    store.save({
      id: 'session_one',
      name: 'first',
      cwd,
      createdAt: '2026-05-05T00:00:00.000Z',
      updatedAt: '2026-05-05T00:01:00.000Z',
      messages: [createUserMessage('hello'), createAssistantMessage('first answer\nwith newline')],
      sandboxSnapshotId: 'sandbox-snapshot-one',
    });
    store.save({
      id: 'session_two',
      cwd,
      createdAt: '2026-05-05T00:00:00.000Z',
      updatedAt: '2026-05-05T00:02:00.000Z',
      messages: [createAssistantMessage('newer answer')],
    });

    expect(resolveLatestSessionId(store, cwd)).toBe('session_two');
    expect(resolveSessionIdByIdOrName(store, 'first')).toEqual({
      status: 'found',
      id: 'session_one',
    });
    expect(resolveSessionIdByIdOrName(store, 'session_two')).toEqual({
      status: 'found',
      id: 'session_two',
    });
    expect(loadedRecordOrMissing(store, 'session_one')?.sandboxSnapshotId).toBe(
      'sandbox-snapshot-one',
    );
    expect(listResumableSessionSummaries(store, cwd)).toEqual([
      {
        id: 'session_two',
        cwd,
        updatedAt: '2026-05-05T00:02:00.000Z',
        messageCount: 1,
        preview: 'newer answer',
        // No user message in this session, so no title.
      },
      {
        id: 'session_one',
        name: 'first',
        cwd,
        updatedAt: '2026-05-05T00:01:00.000Z',
        messageCount: 2,
        preview: 'first answer with newline',
        title: 'hello',
      },
    ]);
  });
});
