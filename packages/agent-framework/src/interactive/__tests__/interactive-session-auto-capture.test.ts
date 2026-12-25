import { existsSync, mkdirSync, readFileSync, rmSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';

import { createWorkspaceMemoryStore } from '../../memory/file-system-memory-store.js';
import {
  createTrustedProjectSessionStoreFixture,
  createTrustedProjectStateFixture,
} from '../../testing/trusted-project-state-fixture.js';
import { InteractiveSession } from '../interactive-session.js';

import type { IAutomaticMemoryConfig } from '../../memory/automatic-memory-types.js';
import type { IMemoryStore } from '../../memory/types.js';
import type { IAIProvider } from '@robota-sdk/agent-core';
import { loadedRecordOrMissing } from './session-load-helpers.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';

const testHost = createTestFrameworkHost();

/**
 * Post-turn auto-capture wired into the live turn (option B: awaited in the execution
 * controller's `finally`, before `persistSession()`, on the completed-turn path, guarded).
 */

const TMP_BASE = realpathSync(mkdtempSync(join(tmpdir(), 'agent-auto-capture-')));

function makeProject(): string {
  const dir = join(TMP_BASE, Math.random().toString(36).slice(2));
  mkdirSync(dir, { recursive: true });
  return dir;
}

function createProvider(response = 'ok'): IAIProvider {
  return {
    name: 'mock',
    version: 'test',
    chat: vi.fn().mockResolvedValue({
      role: 'assistant',
      content: response,
      timestamp: new Date('2026-05-02T00:00:00.000Z'),
    }),
    generateResponse: vi.fn(),
  } as unknown as IAIProvider;
}

async function createMemoryStore(cwd: string): Promise<IMemoryStore> {
  return createWorkspaceMemoryStore(await createTrustedProjectStateFixture(cwd, 'memory'));
}

/** A memory store that only records what is written to it, so nothing written is visible anywhere. */
function createRecordingStore() {
  const append = vi.fn<IMemoryStore['append']>(async (input) => ({
    topic: input.topic,
    topicPath: `${input.topic}.md`,
    indexPath: 'MEMORY.md',
    deduplicated: false,
  }));
  const upsertPending = vi.fn<IMemoryStore['upsertPending']>(async () => undefined);
  const store = {
    loadStartupMemory: async () => ({ content: '', references: [] }),
    append,
    upsertPending,
  } as unknown as IMemoryStore;
  return { store, append, upsertPending };
}

const APPROVAL: IAutomaticMemoryConfig = { policy: 'approval_required' };
const AUTO_SAVE: IAutomaticMemoryConfig = { policy: 'auto_save' };

const CUE = 'remember that this project uses pnpm for package scripts';

beforeEach(() => {
  const home = join(TMP_BASE, 'home');
  mkdirSync(home, { recursive: true });
  vi.stubEnv('HOME', home);
});

afterEach(() => {
  vi.unstubAllEnvs();
  if (existsSync(TMP_BASE)) rmSync(TMP_BASE, { recursive: true, force: true });
});

describe('capture fires on a completed turn (queue-by-default)', () => {
  // Project mutation is Linux-only (stable root-anchored host); refused elsewhere.
  it.runIf(process.platform === 'linux')(
    'approval_required: a memory cue turn QUEUES a candidate + records a memory event (not auto-saved)',
    async () => {
      const cwd = makeProject();
      const sessionStore = await createTrustedProjectSessionStoreFixture(cwd);
      const session = new InteractiveSession({
        model: 'test-model',
        host: testHost,
        cwd,
        provider: createProvider('noted'),
        bare: true,
        sessionStore,
        memoryStore: await createMemoryStore(cwd),
        automaticMemory: APPROVAL,
      });

      await session.submit(CUE);

      // queued, not durably saved
      expect(existsSync(join(cwd, '.agent', 'memory', 'pending.json'))).toBe(true);
      expect(existsSync(join(cwd, '.agent', 'memory', 'MEMORY.md'))).toBe(false);
      // memory event recorded IN this turn's persisted record (proves await-before-persist)
      const saved = loadedRecordOrMissing(sessionStore, session.getSession().getSessionId());
      const types = (saved?.memoryEvents ?? []).map((e) => e.type);
      expect(types).toContain('memory_candidate_extracted');
      expect(types).toContain('memory_candidate_queued');
    },
  );

  // Project mutation is Linux-only (stable root-anchored host); refused elsewhere.
  it.runIf(process.platform === 'linux')(
    'auto_save: a high-confidence cue turn SAVES durably + records a saved event',
    async () => {
      const cwd = makeProject();
      const sessionStore = await createTrustedProjectSessionStoreFixture(cwd);
      const session = new InteractiveSession({
        model: 'test-model',
        host: testHost,
        cwd,
        provider: createProvider('noted'),
        bare: true,
        sessionStore,
        memoryStore: await createMemoryStore(cwd),
        automaticMemory: AUTO_SAVE,
      });

      await session.submit(CUE);

      expect(readFileSync(join(cwd, '.agent', 'memory', 'MEMORY.md'), 'utf8')).toContain(
        'this project uses pnpm for package scripts',
      );
      const saved = loadedRecordOrMissing(sessionStore, session.getSession().getSessionId());
      expect((saved?.memoryEvents ?? []).map((e) => e.type)).toContain('memory_candidate_saved');
    },
  );
});

describe('adapter-gating: no automaticMemory ⇒ capture OFF', () => {
  // Project mutation is Linux-only (stable root-anchored host); refused elsewhere.
  it.runIf(process.platform === 'linux')(
    'a memory-cue turn writes NO pending and records NO memory events',
    async () => {
      const cwd = makeProject();
      const sessionStore = await createTrustedProjectSessionStoreFixture(cwd);
      const session = new InteractiveSession({
        model: 'test-model',
        host: testHost,
        cwd,
        provider: createProvider('ok'),
        bare: true,
        sessionStore,
      });

      await session.submit(CUE);

      expect(existsSync(join(cwd, '.agent', 'memory', 'pending.json'))).toBe(false);
      expect(
        loadedRecordOrMissing(sessionStore, session.getSession().getSessionId())?.memoryEvents,
      ).toEqual([]);
    },
  );
});

describe('sensitive content is refused on the capture path', () => {
  it('auto_save: a cue containing a secret yields NO durable save and NO queued candidate', async () => {
    const cwd = makeProject();
    const { store, append, upsertPending } = createRecordingStore();
    const session = new InteractiveSession({
      model: 'test-model',
      host: testHost,
      cwd,
      provider: createProvider('ok'),
      bare: true,
      memoryStore: store,
      automaticMemory: AUTO_SAVE,
    });
    const events: string[] = [];
    session.on('memory_event', (event) => events.push(event.type));

    // The same session writes an ordinary cue to this store,
    await session.submit(CUE);
    expect(append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ text: expect.stringContaining('uses pnpm for package scripts') }),
    );
    expect(upsertPending).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      'saved',
      expect.anything(),
    );
    append.mockClear();
    upsertPending.mockClear();
    events.length = 0;

    // and sees the secret one, but writes nothing of it.
    await session.submit('remember that my api_key is sk-live-super-secret-value');
    expect(events).toEqual(['memory_candidate_extracted', 'memory_candidate_skipped']);
    expect(append).not.toHaveBeenCalled();
    expect(upsertPending).not.toHaveBeenCalled();
  });
});

describe('guarded: a capture failure never breaks the turn', () => {
  it('an injected store whose writes REJECT does not fail the turn (submit resolves)', async () => {
    const cwd = makeProject();
    const base = await createMemoryStore(cwd);
    const rejectingStore: IMemoryStore = {
      loadStartupMemory: () => base.loadStartupMemory(),
      list: () => base.list(),
      readTopic: (t) => base.readTopic(t),
      recall: (q, b) => base.recall(q, b),
      getPending: (id) => base.getPending(id),
      listPending: (s) => base.listPending(s),
      markPending: (id, s, r) => base.markPending(id, s, r),
      append: async () => {
        throw new Error('boom-append');
      },
      upsertPending: async () => {
        throw new Error('boom-upsert');
      },
    };
    const session = new InteractiveSession({
      model: 'test-model',
      host: testHost,
      cwd,
      provider: createProvider('ok'),
      bare: true,
      memoryStore: rejectingStore,
      automaticMemory: AUTO_SAVE,
    });

    // must resolve (not reject) despite the capture store throwing. Submit resolves WITH the
    // turn's identity rather than nothing, so the case names what it always meant: the turn
    // finished. Asserting `toBeUndefined()` would assert a return type submit no longer has.
    const handle = await session.submit(CUE);
    expect(handle.turnId).toEqual(expect.any(String));
    await expect(handle.completed).resolves.toBeDefined();
  });
});

describe('event lands in the SAME turn record even when capture resolves on a deferred tick', () => {
  // Project mutation is Linux-only (stable root-anchored host); refused elsewhere.
  it.runIf(process.platform === 'linux')(
    'a deferred-resolving injected store still has its event in the persisted record (await-before-persist)',
    async () => {
      const cwd = makeProject();
      const sessionStore = await createTrustedProjectSessionStoreFixture(cwd);
      const base = await createMemoryStore(cwd);
      const defer = <T>(v: () => Promise<T> | T): Promise<T> =>
        new Promise((resolve) => setTimeout(() => resolve(Promise.resolve(v())), 5));
      // every write resolves on a macrotask — if the controller did NOT await capture before persist,
      // the recorded events would miss this turn's persisted record.
      const deferredStore: IMemoryStore = {
        loadStartupMemory: () => base.loadStartupMemory(),
        list: () => base.list(),
        readTopic: (t) => base.readTopic(t),
        recall: (q, b) => base.recall(q, b),
        getPending: (id) => defer(() => base.getPending(id)),
        listPending: (s) => defer(() => base.listPending(s)),
        markPending: (id, s, r) => defer(() => base.markPending(id, s, r)),
        append: (input) => defer(() => base.append(input)),
        upsertPending: (c, s, r) => defer(() => base.upsertPending(c, s, r)),
      };
      const session = new InteractiveSession({
        model: 'test-model',
        host: testHost,
        cwd,
        provider: createProvider('noted'),
        bare: true,
        sessionStore,
        memoryStore: deferredStore,
        automaticMemory: APPROVAL,
      });

      await session.submit(CUE);

      const saved = loadedRecordOrMissing(sessionStore, session.getSession().getSessionId());
      expect((saved?.memoryEvents ?? []).map((e) => e.type)).toContain('memory_candidate_queued');
    },
  );
});
