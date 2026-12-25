import { existsSync, mkdirSync, rmSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { withHoldReadClaim } from '@robota-sdk/agent-interface/session/testing';
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';

import { InteractiveSession } from '../interactive-session.js';

import type {
  IMemoryStore,
  IMemoryBudget,
  IMemoryRetrievalResult,
  IPerTurnRecallConfig,
} from '../../memory/types.js';
import type { IAIProvider, TUniversalMessage } from '@robota-sdk/agent-core';
import type {
  IInteractiveSessionRecord,
  IInteractiveSessionStore,
} from '@robota-sdk/agent-interface/session';
import { loadedRecord } from './session-load-helpers.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';

const testHost = createTestFrameworkHost();

/**
 * Per-turn recall wired into the live turn: query = the turn input, rendered under a
 * distinct `<recalled-memory>` label, injected EPHEMERALLY into that turn's model call (never persisted),
 * adapter-gated on a surface-supplied `recallMemory` policy, guarded (recall failure never breaks the turn).
 */

const TMP_BASE = realpathSync(mkdtempSync(join(tmpdir(), 'agent-recall-')));
const RECALL_BODY = '### deploy\nThe staging deploy key rotates every 30 days.';
const BUDGET: IMemoryBudget = { maxTopics: 4, maxTopicChars: 2000 };

function makeProject(): string {
  const dir = join(TMP_BASE, Math.random().toString(36).slice(2));
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Records every messages array the model was called with, so we can assert what reached the provider. */
function createProvider(): { provider: IAIProvider; calls: TUniversalMessage[][] } {
  const calls: TUniversalMessage[][] = [];
  const provider = {
    name: 'mock',
    version: 'test',
    chat: vi.fn(async (messages: TUniversalMessage[]) => {
      calls.push([...messages]);
      return { role: 'assistant', content: 'ok', timestamp: new Date('2026-05-02T00:00:00.000Z') };
    }),
    generateResponse: vi.fn(),
  } as unknown as IAIProvider;
  return { provider, calls };
}

/** A neutral fake IMemoryStore. `recall` is a spy returning a canned hit (or throwing for the guard test). */
function createFakeStore(
  recall: (query: string, budget: IMemoryBudget) => Promise<IMemoryRetrievalResult>,
): IMemoryStore {
  return {
    loadStartupMemory: async () => ({ content: '', references: [] }),
    list: async () => ({ topics: [], indexPath: '', hasIndex: false }),
    readTopic: async () => '',
    append: async () => ({ topic: 'x', path: 'x', deduplicated: false }),
    recall: vi.fn(recall),
    getPending: async () => undefined,
    listPending: async () => [],
    markPending: async () => ({}) as never,
    upsertPending: async () => {},
  } as unknown as IMemoryStore;
}

/** A session store held in memory: what a session saves is there to read on every platform. */
function createSessionStore(): IInteractiveSessionStore {
  const records = new Map<string, IInteractiveSessionRecord>();
  return withHoldReadClaim({
    load: (id: string) => {
      const record = records.get(id);
      return record === undefined
        ? { status: 'missing' as const }
        : { status: 'valid' as const, record };
    },
    save: (record: IInteractiveSessionRecord) => {
      records.set(record.id, structuredClone(record));
    },
    list: () => [],
    delete: (id: string) => records.delete(id),
  });
}

const RECALL_ON: IPerTurnRecallConfig = { budget: BUDGET };

beforeEach(() => {
  const home = join(TMP_BASE, 'home');
  mkdirSync(home, { recursive: true });
  vi.stubEnv('HOME', home);
});

afterEach(() => {
  vi.unstubAllEnvs();
  if (existsSync(TMP_BASE)) rmSync(TMP_BASE, { recursive: true, force: true });
});

describe('per-turn recall wiring', () => {
  it('with a recallMemory policy, a turn recalls (query=input) and the block reaches the model', async () => {
    const cwd = makeProject();
    const { provider, calls } = createProvider();
    const store = createFakeStore(async () => ({
      content: RECALL_BODY,
      references: [{ topic: 'deploy', path: 'deploy.md', score: 5, truncated: false }],
      truncated: false,
    }));
    const session = new InteractiveSession({
      model: 'test-model',
      host: testHost,
      cwd,
      provider,
      bare: true,
      memoryStore: store,
      recallMemory: RECALL_ON,
    });

    await session.submit('how do I rotate the deploy key?');

    expect(store.recall).toHaveBeenCalledWith('how do I rotate the deploy key?', BUDGET);
    const systemBlocks = calls[0].filter((m) => m.role === 'system');
    expect(systemBlocks.some((m) => (m.content ?? '').includes('<recalled-memory>'))).toBe(true);
    expect(systemBlocks.some((m) => (m.content ?? '').includes('staging deploy key'))).toBe(true);
  });

  it('the recalled block is EPHEMERAL — absent from the persisted session record', async () => {
    const cwd = makeProject();
    const sessionStore = createSessionStore();
    const { provider, calls } = createProvider();
    const store = createFakeStore(async () => ({
      content: RECALL_BODY,
      references: [{ topic: 'deploy', path: 'deploy.md', score: 5, truncated: false }],
      truncated: false,
    }));
    const session = new InteractiveSession({
      model: 'test-model',
      host: testHost,
      cwd,
      provider,
      bare: true,
      sessionStore,
      memoryStore: store,
      recallMemory: RECALL_ON,
    });

    await session.submit('rotate the deploy key');

    // The turn carried the block and was saved with its prompt; the block alone is left out.
    expect(JSON.stringify(calls[0])).toContain('staging deploy key');
    const saved = JSON.stringify(loadedRecord(sessionStore, session.getSession().getSessionId()));
    expect(saved).toContain('rotate the deploy key');
    expect(saved).not.toContain('recalled-memory');
    expect(saved).not.toContain('staging deploy key');
  });

  it('adapter-gating — no recallMemory policy ⇒ no recall call, no block', async () => {
    const cwd = makeProject();
    const { provider, calls } = createProvider();
    const store = createFakeStore(async () => ({
      content: RECALL_BODY,
      references: [],
      truncated: false,
    }));
    const session = new InteractiveSession({
      model: 'test-model',
      host: testHost,
      cwd,
      provider,
      bare: true,
      memoryStore: store,
    });

    await session.submit('rotate the deploy key');

    expect(store.recall).not.toHaveBeenCalled();
    const systemBlocks = calls[0].filter((m) => m.role === 'system');
    expect(systemBlocks.some((m) => (m.content ?? '').includes('<recalled-memory>'))).toBe(false);
  });

  it('guarded — a recall that THROWS does not fail the turn (no block, turn completes)', async () => {
    const cwd = makeProject();
    const { provider, calls } = createProvider();
    const store = createFakeStore(async () => {
      throw new Error('semantic backend unavailable');
    });
    const session = new InteractiveSession({
      model: 'test-model',
      host: testHost,
      cwd,
      provider,
      bare: true,
      memoryStore: store,
      recallMemory: RECALL_ON,
    });

    await expect(session.submit('rotate the deploy key')).resolves.not.toThrow();
    expect(provider.chat).toHaveBeenCalledTimes(1); // the turn still ran
    const systemBlocks = calls[0].filter((m) => m.role === 'system');
    expect(systemBlocks.some((m) => (m.content ?? '').includes('<recalled-memory>'))).toBe(false);
  });

  it('recall is called with the surface-supplied budget', async () => {
    const cwd = makeProject();
    const { provider } = createProvider();
    const recallSpy = vi.fn(async () => ({ content: '', references: [], truncated: false }));
    const store = createFakeStore(recallSpy);
    const session = new InteractiveSession({
      model: 'test-model',
      host: testHost,
      cwd,
      provider,
      bare: true,
      memoryStore: store,
      recallMemory: { budget: { maxTopics: 2, maxTopicChars: 500 } },
    });

    await session.submit('anything');

    expect(recallSpy).toHaveBeenCalledWith('anything', { maxTopics: 2, maxTopicChars: 500 });
  });

  it('a recall with references records provenance and emits memory_retrieved', async () => {
    const cwd = makeProject();
    const { provider } = createProvider();
    const references = [
      { topic: 'deploy', path: 'deploy.md', score: 5, truncated: false },
      { topic: 'pnpm', path: 'pnpm.md', score: 3, truncated: true },
    ];
    const store = createFakeStore(async () => ({
      content: RECALL_BODY,
      references,
      truncated: false,
    }));
    const session = new InteractiveSession({
      model: 'test-model',
      host: testHost,
      cwd,
      provider,
      bare: true,
      memoryStore: store,
      recallMemory: RECALL_ON,
    });
    const emitted: unknown[] = [];
    session.on('memory_event', (event) => emitted.push(event));

    await session.submit('how do I rotate the deploy key?');

    expect(session.getUsedMemoryReferences()).toEqual(references);
    expect(emitted).toHaveLength(2);
    expect(emitted[0]).toMatchObject({ type: 'memory_retrieved', topic: 'deploy' });
    expect(emitted[1]).toMatchObject({ type: 'memory_retrieved', topic: 'pnpm' });

    // The visible notice renders AFTER the turn's own messages, never ahead of them —
    // recall runs before `executePromptTurn`, so recording it immediately (the first cut of this
    // fix) put it first instead.
    const kinds = session.getFullHistory().map((entry) => entry.type);
    const userIndex = kinds.indexOf('user');
    const memoryEventIndex = kinds.indexOf('memory-event');
    expect(userIndex).toBeGreaterThanOrEqual(0);
    expect(memoryEventIndex).toBeGreaterThan(userIndex);
  });

  it('usedMemoryReferences resets each turn — no leftover from a prior recall', async () => {
    const cwd = makeProject();
    const { provider } = createProvider();
    let call = 0;
    const store = createFakeStore(async () => {
      call += 1;
      return call === 1
        ? {
            content: RECALL_BODY,
            references: [{ topic: 'deploy', path: 'deploy.md', score: 5, truncated: false }],
            truncated: false,
          }
        : { content: '', references: [], truncated: false };
    });
    const session = new InteractiveSession({
      model: 'test-model',
      host: testHost,
      cwd,
      provider,
      bare: true,
      memoryStore: store,
      recallMemory: RECALL_ON,
    });

    await session.submit('rotate the deploy key');
    expect(session.getUsedMemoryReferences()).toHaveLength(1);

    await session.submit('anything else, no memory this time');
    expect(session.getUsedMemoryReferences()).toEqual([]);
  });

  it('an empty recall result records nothing and emits no memory_retrieved event', async () => {
    const cwd = makeProject();
    const { provider } = createProvider();
    const store = createFakeStore(async () => ({ content: '', references: [], truncated: false }));
    const session = new InteractiveSession({
      model: 'test-model',
      host: testHost,
      cwd,
      provider,
      bare: true,
      memoryStore: store,
      recallMemory: RECALL_ON,
    });
    const emitted: unknown[] = [];
    session.on('memory_event', (event) => emitted.push(event));

    await session.submit('anything');

    expect(session.getUsedMemoryReferences()).toEqual([]);
    expect(emitted).toHaveLength(0);
  });
});
