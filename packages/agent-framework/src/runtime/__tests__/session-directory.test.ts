/**
 * The served runtime's session directory: what each client's view lists, when a client may
 * not leave its session, and that a switch or a new session moves that client alone.
 */

import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readCurrentProcessIdentity, readProcessStartTime } from '@robota-sdk/agent-core/node';
import { leaveProcessMarker } from '@robota-sdk/agent-core/testing';
import { withHoldReadClaim } from '@robota-sdk/agent-interface/session/testing';
import { SessionAuthorshipRefusedError } from '../../interactive/session-authorship-gate.js';
import { SessionPool } from '../session-pool.js';
import {
  isSessionChangeRefusal,
  isSessionDeleteRefusal,
} from '@robota-sdk/agent-interface/session';
import { NodeSessionStore } from '@robota-sdk/agent-session/node';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createServeSessionDirectory } from '../session-directory.js';

import type { TServeDirectorySession } from '../session-directory.js';
import type { SessionSlot } from '../session-slot.js';
import type {
  IInteractiveSession,
  IInteractiveSessionRecord,
  IInteractiveSessionStore,
  ISessionClaim,
  ISessionListEntry,
  TSessionChangeRefusalCode,
  TSessionDeleteRefusalCode,
} from '@robota-sdk/agent-interface/session';

type IBackgroundTaskState = ReturnType<IInteractiveSession['listBackgroundTasks']>[number];

const CWD = '/work/project';

function record(id: string, updatedAt: string, cwd = CWD): IInteractiveSessionRecord {
  return {
    id,
    cwd,
    createdAt: updatedAt,
    updatedAt,
    messages: [
      {
        id: `${id}-m`,
        role: 'assistant',
        content: `reply in ${id}`,
        state: 'complete',
        timestamp: new Date(updatedAt),
      },
    ],
  } as IInteractiveSessionRecord;
}

function storeOf(
  entries: ISessionListEntry[],
): IInteractiveSessionStore & { entries: ISessionListEntry[] } {
  const store: Omit<IInteractiveSessionStore, 'claim' | 'lend' | 'hasWriter'> & {
    entries: ISessionListEntry[];
  } = {
    entries,
    save: (saved) => {
      const index = entries.findIndex((entry) => entry.id === saved.id);
      const entry = { id: saved.id, outcome: { status: 'valid' as const, record: saved } };
      if (index === -1) entries.push(entry);
      else entries[index] = entry;
    },
    load: (id) => entries.find((entry) => entry.id === id)?.outcome ?? { status: 'missing' },
    list: () => entries,
    delete: (id) => {
      const index = entries.findIndex((entry) => entry.id === id);
      if (index !== -1) entries.splice(index, 1);
    },
  };
  return withHoldReadClaim(store);
}

const STORED = (): ReturnType<typeof storeOf> =>
  storeOf([
    { id: 'a', outcome: { status: 'valid', record: record('a', '2026-09-01T00:00:00Z') } },
    { id: 'b', outcome: { status: 'valid', record: record('b', '2026-09-02T00:00:00Z') } },
  ]);

interface IFakeState {
  readonly id: string;
  executing: boolean;
  activity: 'working' | 'needs-input' | 'idle' | undefined;
  queued: string | null;
  tasks: Pick<IBackgroundTaskState, 'id' | 'status'>[];
  shutdown: ReturnType<typeof vi.fn>;
}

/** The members the pool and the directory read, typed as the session the pool holds. */
type TFakeSession = IInteractiveSession & TServeDirectorySession & IFakeState;

function fakeSession(id: string, init: () => Promise<void> = async () => undefined): TFakeSession {
  const session = {
    id,
    executing: false,
    activity: 'idle',
    queued: null,
    tasks: [],
    isExecuting: () => session.executing,
    getPendingPrompt: () => session.queued,
    getPendingCount: () => (session.queued === null ? 0 : 1),
    listBackgroundTasks: () => session.tasks as IBackgroundTaskState[],
    getSession: () => ({ getSessionId: () => id }),
    getLocalActivityStatus: () => session.activity,
    whenInitialized: init,
    on: () => undefined,
    off: () => undefined,
    shutdown: vi.fn(async () => undefined),
  } as unknown as TFakeSession;
  return session;
}

function served(
  primary: TFakeSession,
  store: IInteractiveSessionStore,
  build: (resumeSessionId: string | undefined) => TFakeSession = (resumeSessionId) =>
    fakeSession(resumeSessionId ?? 'fresh'),
  options: {
    maxLive?: number;
    stopping?: () => boolean;
    activity?: { enter(): (() => void) | undefined };
    poolActivity?: { enter(): (() => void) | undefined };
    buildAccepted?: (id: string, digest: string, signal: AbortSignal) => TFakeSession;
  } = {},
) {
  const buildSession = vi.fn(build);
  const pool = new SessionPool<TFakeSession>({
    primary,
    build: buildSession,
    ...(options.buildAccepted !== undefined ? { buildAccepted: options.buildAccepted } : {}),
    ...(options.maxLive !== undefined ? { maxLive: options.maxLive } : {}),
    ...(options.poolActivity !== undefined ? { activity: options.poolActivity } : {}),
  });
  const directory = createServeSessionDirectory<TFakeSession, SessionSlot<TFakeSession>>();
  directory.attach({
    pool,
    primary,
    store,
    cwd: CWD,
    ...(options.stopping !== undefined ? { isStopping: options.stopping } : {}),
    ...(options.activity !== undefined ? { sessionActivity: options.activity } : {}),
  });
  return { pool, directory, buildSession };
}

async function refusalOf(change: Promise<void>): Promise<TSessionChangeRefusalCode> {
  const error = await change.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!isSessionChangeRefusal(error)) throw new Error(`expected a refusal, got ${String(error)}`);
  return error.code;
}

async function deleteRefusalOf(change: Promise<void>): Promise<TSessionDeleteRefusalCode> {
  const error = await change.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!isSessionDeleteRefusal(error))
    throw new Error(`expected a delete refusal, got ${String(error)}`);
  return error.code;
}

/** A live process other than this one: the one that started this test worker. */
function anotherLiveProcess() {
  const { startTime: _ignored, ...here } = readCurrentProcessIdentity();
  const startTime = readProcessStartTime(process.ppid);
  return { ...here, pid: process.ppid, ...(startTime === undefined ? {} : { startTime }) };
}

/**
 * Real stores over one directory of saved sessions, the way two processes of a workspace each hold
 * their own, and a served runtime over one of them. Call it inside a `describe`: after each test it
 * lets every claim it took go and removes the directories.
 */
function realStoresHarness() {
  const directories: string[] = [];
  const claimed: ISessionClaim[] = [];
  afterEach(() => {
    for (const claim of claimed.splice(0)) claim.release();
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  const emptied = (id: string, updatedAt: string): IInteractiveSessionRecord => ({
    ...record(id, updatedAt),
    messages: [],
  });

  /**
   * Two stores over one directory of saved sessions: `mine` is the served runtime's, `theirs` stands
   * for the other process.
   */
  function sharedStores(saved: IInteractiveSessionRecord[]) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'serve-directory-')));
    directories.push(dir);
    const mine = new NodeSessionStore(dir, { sealing: 'plain' });
    for (const entry of saved) mine.save(entry);
    return {
      mine,
      theirs: new NodeSessionStore(dir, { sealing: 'plain' }),
      claims: join(dir, 'claims'),
    };
  }

  /**
   * A served runtime over `store` whose session `primaryId` holds its claim, and whose sessions claim
   * their id as they start and let it go as they shut down, as a real session does: a claim another
   * writer holds refuses the start.
   */
  function runtimeOver(store: NodeSessionStore, primaryId: string) {
    claimed.push(store.claim(primaryId));
    return served(fakeSession(primaryId), store, (resumeSessionId) => {
      let claim: ISessionClaim | undefined;
      const session = fakeSession(resumeSessionId ?? 'fresh', async () => {
        if (resumeSessionId === undefined) return;
        claim = store.claim(resumeSessionId);
        claimed.push(claim);
      });
      session.shutdown.mockImplementation(async () => claim?.release());
      return session;
    });
  }

  return { claimed, emptied, sharedStores, runtimeOver };
}

describe('serve session directory', () => {
  it('offers a safe local terminal remedy before asking about a sandbox snapshot', async () => {
    const digest = 'a'.repeat(64);
    const store = storeOf([
      {
        id: 'planted',
        outcome: {
          status: 'valid',
          record: { ...record('planted', '2026-09-02T00:00:00Z'), sandboxSnapshotId: 'snapshot' },
          authorship: 'unverified',
          digest,
        },
      },
    ]);
    const { directory } = served(fakeSession('primary'), store);
    const binding = directory.bindOwner('drive');
    expect(await binding.ownerDirectory.question('planted')).toEqual({
      kind: 'refused',
      message:
        'This session requires sandbox setup that cannot be cancelled while attached. Review it in a local interactive terminal with --resume and its session ID.',
    });
    binding.release();
  });

  it('cannot use a cancelled answer for a later question about the same bytes', async () => {
    const digest = 'a'.repeat(64);
    const store = storeOf([
      {
        id: 'planted',
        outcome: {
          status: 'valid',
          record: record('planted', '2026-09-02T00:00:00Z'),
          authorship: 'unverified',
          digest,
        },
      },
    ]);
    const buildAccepted = vi.fn((id: string) => fakeSession(id));
    const { directory } = served(fakeSession('primary'), store, undefined, { buildAccepted });
    const binding = directory.bindOwner('drive');
    const first = await binding.ownerDirectory.question('planted');
    binding.ownerDirectory.invalidate();
    const second = await binding.ownerDirectory.question('planted');
    if (first.kind !== 'accept' || second.kind !== 'accept') throw new Error('Expected questions');
    expect(first.questionId).not.toBe(second.questionId);
    await expect(
      binding.ownerDirectory.openAccepted(
        'planted',
        digest,
        first.questionId,
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(buildAccepted).not.toHaveBeenCalled();
    await binding.ownerDirectory.openAccepted(
      'planted',
      digest,
      second.questionId,
      new AbortController().signal,
    );
    expect(binding.session.current.getSession().getSessionId()).toBe('planted');
    binding.release();
  });
  it('accepts only the exact question for this owner binding, once', async () => {
    const digest = 'a'.repeat(64);
    const store = storeOf([
      {
        id: 'planted',
        outcome: {
          status: 'valid',
          record: record('planted', '2026-09-02T00:00:00Z'),
          authorship: 'unverified',
          digest,
        },
      },
    ]);
    const buildAccepted = vi.fn((id: string) => fakeSession(id));
    const { directory } = served(fakeSession('primary'), store, undefined, { buildAccepted });
    const binding = directory.bindOwner('drive');
    const signal = new AbortController().signal;

    const question = await binding.ownerDirectory.question('planted');
    expect(question).toMatchObject({ kind: 'accept', digest });
    if (question.kind !== 'accept') throw new Error('Expected owner question');
    expect(JSON.stringify(question)).not.toContain('reply in planted');
    const other = directory.bindOwner('drive');
    await expect(
      other.ownerDirectory.openAccepted('planted', digest, question.questionId, signal),
    ).rejects.toThrow();
    other.release();
    await expect(
      binding.ownerDirectory.openAccepted('planted', 'b'.repeat(64), question.questionId, signal),
    ).rejects.toThrow();
    expect(buildAccepted).not.toHaveBeenCalled();
    await binding.ownerDirectory.openAccepted('planted', digest, question.questionId, signal);
    expect(binding.session.current.getSession().getSessionId()).toBe('planted');
    await expect(
      binding.ownerDirectory.openAccepted('planted', digest, question.questionId, signal),
    ).rejects.toThrow();
    binding.release();
  });

  it('invalidates a question when the owner binding ends', async () => {
    const digest = 'a'.repeat(64);
    const store = storeOf([
      {
        id: 'planted',
        outcome: {
          status: 'valid',
          record: record('planted', '2026-09-02T00:00:00Z'),
          authorship: 'unverified',
          digest,
        },
      },
    ]);
    const buildAccepted = vi.fn((id: string) => fakeSession(id));
    const { directory } = served(fakeSession('primary'), store, undefined, { buildAccepted });
    const binding = directory.bindOwner('drive');
    const question = await binding.ownerDirectory.question('planted');
    if (question.kind !== 'accept') throw new Error('Expected owner question');
    binding.release();

    await expect(
      binding.ownerDirectory.openAccepted(
        'planted',
        digest,
        question.questionId,
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(buildAccepted).not.toHaveBeenCalled();
  });
  it("lists this workspace's sessions newest first, which are live, and the unreadable ids", () => {
    const store = storeOf([
      { id: 'old', outcome: { status: 'valid', record: record('old', '2026-09-01T00:00:00Z') } },
      { id: 'new', outcome: { status: 'valid', record: record('new', '2026-09-20T00:00:00Z') } },
      {
        id: 'elsewhere',
        outcome: { status: 'valid', record: record('elsewhere', '2026-09-25T00:00:00Z', '/other') },
      },
      // This workspace's own unreadable record carries the peeked `cwd` that let it be
      // told apart from a legacy record of another folder in the same store.
      { id: 'broken', outcome: { status: 'corrupt', issues: [], cwd: CWD } },
    ]);
    const { directory } = served(fakeSession('new'), store);
    directory.bind('drive');

    const listing = directory.listSessions();

    // A caller with no binding is on the primary session.
    expect(listing.currentSessionId).toBe('new');
    expect(listing.sessions.map((row) => row.id)).toEqual(['new', 'old']);
    expect(listing.sessions[0]).toMatchObject({
      cwd: CWD,
      messageCount: 1,
      live: true,
      clients: 1,
    });
    expect(listing.sessions[1]).toMatchObject({ live: false, clients: 0 });
    expect(listing.unreadableSessionIds).toEqual(['broken']);
  });

  it('moves only the client that switched, and each view says which session is its own', async () => {
    const { directory, buildSession } = served(fakeSession('a'), STORED());
    const mover = directory.bind('drive');
    const stayer = directory.bind('drive');

    await mover.directory.switchSession('b');

    expect(buildSession).toHaveBeenCalledWith('b');
    expect(mover.session.current.id).toBe('b');
    expect(stayer.session.current.id).toBe('a');
    const moved = mover.directory.listSessions();
    const stayed = stayer.directory.listSessions();
    expect(moved.currentSessionId).toBe('b');
    expect(stayed.currentSessionId).toBe('a');
    for (const listing of [moved, stayed]) {
      expect(listing.sessions).toEqual([
        expect.objectContaining({ id: 'b', live: true, clients: 1 }),
        expect.objectContaining({ id: 'a', live: true, clients: 1 }),
      ]);
    }
  });

  it('shares the live instance when a second client switches to a session already open', async () => {
    const { directory, buildSession } = served(fakeSession('a'), STORED());
    const first = directory.bind('drive');
    const second = directory.bind('observe');

    await first.directory.switchSession('b');
    await second.directory.switchSession('b');

    expect(buildSession).toHaveBeenCalledTimes(1);
    expect(second.session.current).toBe(first.session.current);
    expect(first.directory.listSessions().sessions[0]).toMatchObject({ id: 'b', clients: 2 });
  });

  it('starts a new session that is saved before it becomes the client’s own', async () => {
    const store = storeOf([
      { id: 'a', outcome: { status: 'valid', record: record('a', '2026-09-01T00:00:00Z') } },
    ]);
    const { directory, buildSession } = served(fakeSession('a'), store, () =>
      fakeSession('fresh', async () => {
        store.save(record('fresh', '2026-09-26T00:00:00Z'));
      }),
    );
    const binding = directory.bind('drive');

    await binding.directory.newSession();

    expect(buildSession).toHaveBeenCalledWith(undefined);
    expect(binding.session.current.id).toBe('fresh');
    expect(binding.directory.listSessions().sessions.map((row) => row.id)).toEqual(['fresh', 'a']);
  });

  it('treats switching to the client’s own session as nothing to do', async () => {
    const { directory, buildSession } = served(fakeSession('a'), STORED());
    const binding = directory.bind('drive');
    binding.session.current.activity = 'needs-input';

    await binding.directory.switchSession('a');

    expect(buildSession).not.toHaveBeenCalled();
  });

  it('refuses an unknown or unreadable session with its code', async () => {
    const store = storeOf([
      { id: 'a', outcome: { status: 'valid', record: record('a', '2026-09-01T00:00:00Z') } },
      { id: 'broken', outcome: { status: 'unsupported', schemaVersion: 99, cwd: CWD } },
      {
        id: 'elsewhere',
        outcome: { status: 'valid', record: record('elsewhere', '2026-09-02T00:00:00Z', '/other') },
      },
    ]);
    const { directory, buildSession } = served(fakeSession('a'), store);
    const { directory: view } = directory.bind('drive');

    await expect(view.switchSession('nope')).rejects.toThrow('No session nope in this workspace.');
    expect(await refusalOf(view.switchSession('nope'))).toBe('unknown_session');
    expect(await refusalOf(view.switchSession('elsewhere'))).toBe('unknown_session');
    expect(await refusalOf(view.switchSession('broken'))).toBe('unreadable');
    expect(buildSession).not.toHaveBeenCalled();
  });

  // No client can say yet that a record nobody vouched for is the owner's.
  describe('records a store that seals does not verify as the owner’s', () => {
    const unverified = (id: string, updatedAt: string): ISessionListEntry => ({
      id,
      outcome: { status: 'valid', record: record(id, updatedAt), authorship: 'unverified' },
    });
    const verified = (id: string, updatedAt: string): ISessionListEntry => ({
      id,
      outcome: { status: 'valid', record: record(id, updatedAt), authorship: 'verified' },
    });

    it('are refused from disk with the session’s own reason, and nothing is built', async () => {
      const store = storeOf([
        verified('mine', '2026-09-01T00:00:00Z'),
        unverified('planted', '2026-09-02T00:00:00Z'),
      ]);
      const { directory, buildSession } = served(fakeSession('mine'), store);
      const { directory: view } = directory.bind('drive');

      await expect(view.switchSession('planted')).rejects.toThrow(
        new SessionAuthorshipRefusedError('planted', 'unverified').message,
      );
      expect(await refusalOf(view.switchSession('planted'))).toBe('unverified');
      expect(buildSession).not.toHaveBeenCalled();
    });

    it('stay reachable while the pool runs them, as their claim holds them', async () => {
      const store = storeOf([
        verified('mine', '2026-09-01T00:00:00Z'),
        unverified('running', '2026-09-02T00:00:00Z'),
      ]);
      const { directory } = served(fakeSession('running'), store);
      const other = directory.bind('drive');
      await other.directory.switchSession('mine');
      const back = other.directory.switchSession('running');

      await expect(back).resolves.toBeUndefined();
      expect(other.session.current.id).toBe('running');
    });

    it('are listed after every verified one, whatever time they give, and carry their authorship', () => {
      const store = storeOf([
        verified('mine-old', '2026-09-01T00:00:00Z'),
        unverified('planted-future', '2999-01-01T00:00:00Z'),
        verified('mine-new', '2026-09-03T00:00:00Z'),
      ]);
      const { directory } = served(fakeSession('mine-new'), store);

      const listing = directory.listSessions();

      expect(listing.sessions.map((row) => [row.id, row.authorship])).toEqual([
        ['mine-new', 'verified'],
        ['mine-old', 'verified'],
        ['planted-future', 'unverified'],
      ]);
    });

    it('are never reused as an empty session, nor landed in when the current one is deleted', async () => {
      const empty = (entry: ISessionListEntry): ISessionListEntry =>
        entry.outcome.status === 'valid'
          ? {
              ...entry,
              outcome: { ...entry.outcome, record: { ...entry.outcome.record, messages: [] } },
            }
          : entry;
      const store = storeOf([
        verified('mine', '2026-09-01T00:00:00Z'),
        empty(unverified('planted-empty', '2026-09-02T00:00:00Z')),
      ]);
      const { directory, buildSession } = served(fakeSession('primary'), store);
      const binding = directory.bind('drive');

      await binding.directory.newSession();
      expect(buildSession).toHaveBeenLastCalledWith(undefined);

      await binding.directory.switchSession('mine');
      await binding.directory.deleteSession('mine');
      expect(buildSession).toHaveBeenLastCalledWith(undefined);
      expect(buildSession).not.toHaveBeenCalledWith('planted-empty');
    });
  });

  it('refuses a sealed session whose keys are locked by name, not as an unknown one', async () => {
    const base = STORED();
    const store = {
      ...base,
      load: (id: string) => (id === 'sealed' ? ({ status: 'locked' } as const) : base.load(id)),
    };
    const { directory, buildSession } = served(fakeSession('a'), store);
    const { directory: view } = directory.bind('drive');

    expect(await refusalOf(view.switchSession('sealed'))).toBe('unreadable');
    await expect(view.switchSession('sealed')).rejects.toThrow(
      'Session sealed is sealed and locked; unlock to open it.',
    );
    expect(await refusalOf(view.switchSession('nope'))).toBe('unknown_session');
    expect(buildSession).not.toHaveBeenCalled();
  });

  it('lists how many sessions are sealed and locked, and names the lock on rename and delete', async () => {
    const base = STORED();
    const store = {
      ...base,
      load: (id: string) => (id === 'sealed' ? ({ status: 'locked' } as const) : base.load(id)),
      scan: () => ({ entries: base.list(), locked: 2 }),
    };
    const { directory } = served(fakeSession('a'), store);
    const { directory: view } = directory.bind('drive');

    const listing = view.listSessions();
    expect(listing.lockedSessionCount).toBe(2);
    expect(listing.sessions.map((session) => session.id)).toEqual(['b', 'a']);
    await expect(view.renameSession('sealed', 'x')).rejects.toThrow(
      'Session sealed is sealed and locked; unlock to open it.',
    );
    await expect(view.deleteSession('sealed')).rejects.toThrow(
      'Session sealed is sealed and locked; unlock to open it.',
    );
    await expect(view.deleteSession('nope')).rejects.toThrow('No session nope in this workspace.');
  });

  it('counts every sealed session it cannot open, keys locked or not here, under the one key', () => {
    const base = STORED();
    const store = { ...base, scan: () => ({ entries: base.list(), locked: 1, noKeys: 2 }) };
    const { directory } = served(fakeSession('a'), store);

    const listing = directory.bind('drive').directory.listSessions();

    expect(listing.lockedSessionCount).toBe(3);
    // Why each does not open stays in this process: the listing gains no key for it.
    expect(Object.keys(listing).sort()).toEqual([
      'currentSessionId',
      'lockedSessionCount',
      'sessions',
      'unreadableSessionIds',
    ]);
  });

  it.each([
    [
      'a turn is running',
      (s: TFakeSession) => {
        s.executing = true;
      },
    ],
    [
      'input is queued',
      (s: TFakeSession) => {
        s.queued = 'next message';
      },
    ],
    [
      'a background task is live',
      (s: TFakeSession) => {
        s.tasks = [{ id: 't', status: 'running' }];
      },
    ],
  ])('lets a client leave while %s, and keeps that session running', async (_label, arrange) => {
    const store = STORED();
    const left = fakeSession('b');
    arrange(left);
    const { directory } = served(fakeSession('a'), store, (resumeSessionId) =>
      resumeSessionId === 'b' ? left : fakeSession(resumeSessionId ?? 'fresh'),
    );
    const binding = directory.bind('drive');
    await binding.directory.switchSession('b');

    await binding.directory.switchSession('a');
    expect(binding.session.current.id).toBe('a');
    await binding.directory.newSession();
    expect(binding.session.current.id).toBe('fresh');

    expect(left.shutdown).not.toHaveBeenCalled();
    expect(binding.directory.listSessions().sessions).toContainEqual(
      expect.objectContaining({ id: 'b', live: true, clients: 0 }),
    );
  });

  it('refuses the last driver of a session with a prompt pending, and no one else', async () => {
    const { directory, buildSession } = served(fakeSession('a'), STORED());
    const driver = directory.bind('drive');
    const observer = directory.bind('observe');
    driver.session.current.activity = 'needs-input';

    expect(await refusalOf(driver.directory.switchSession('b'))).toBe('prompt_pending');
    expect(await refusalOf(driver.directory.newSession())).toBe('prompt_pending');
    expect(buildSession).not.toHaveBeenCalled();
    expect(driver.session.current.id).toBe('a');

    // An observer never answers the prompt, so its leaving strands nothing.
    await observer.directory.switchSession('b');
    expect(observer.session.current.id).toBe('b');

    // A second driver on the session can answer it, so the first may go.
    const second = directory.bind('drive');
    await driver.directory.switchSession('b');
    expect(driver.session.current.id).toBe('b');
    expect(second.session.current.id).toBe('a');
  });

  it('refuses every change once the runtime is stopping', async () => {
    let stopping = false;
    const { directory, buildSession } = served(fakeSession('a'), STORED(), undefined, {
      stopping: () => stopping,
    });
    const binding = directory.bind('drive');
    stopping = true;

    expect(await refusalOf(binding.directory.newSession())).toBe('stopping');
    expect(await refusalOf(binding.directory.switchSession('b'))).toBe('stopping');
    expect(buildSession).not.toHaveBeenCalled();
  });

  it("refuses a client's second change while its first is under way, not another client's", async () => {
    let release: () => void = () => undefined;
    const { directory, buildSession } = served(fakeSession('a'), STORED(), (resumeSessionId) =>
      resumeSessionId === undefined
        ? fakeSession(
            'fresh',
            () =>
              new Promise<void>((resolve) => {
                release = resolve;
              }),
          )
        : fakeSession(resumeSessionId),
    );
    const busy = directory.bind('drive');
    const other = directory.bind('drive');

    const first = busy.directory.newSession();
    expect(await refusalOf(busy.directory.switchSession('b'))).toBe('in_progress');
    await other.directory.switchSession('b');
    release();
    await first;

    expect(busy.session.current.id).toBe('fresh');
    expect(other.session.current.id).toBe('b');
    expect(buildSession).toHaveBeenCalledTimes(2);
  });

  it('keeps the client on its session when the next one fails to start, and discards the failed one', async () => {
    const failed = fakeSession('fresh', async () => {
      throw new Error('provider unavailable');
    });
    const { directory } = served(fakeSession('a'), storeOf([]), () => failed);
    const binding = directory.bind('drive');

    await expect(binding.directory.newSession()).rejects.toThrow(
      'The session could not be started: provider unavailable',
    );
    expect(await refusalOf(binding.directory.newSession())).toBe('start_failed');
    expect(failed.shutdown).toHaveBeenCalled();
    expect(binding.session.current.id).toBe('a');
  });

  it('refuses with limit when every live session has a client or work', async () => {
    const store = storeOf([
      { id: 'a', outcome: { status: 'valid', record: record('a', '2026-09-01T00:00:00Z') } },
      { id: 'b', outcome: { status: 'valid', record: record('b', '2026-09-02T00:00:00Z') } },
      { id: 'c', outcome: { status: 'valid', record: record('c', '2026-09-03T00:00:00Z') } },
    ]);
    const { directory } = served(fakeSession('a'), store, undefined, { maxLive: 2 });
    const onB = directory.bind('drive');
    await onB.directory.switchSession('b');
    const binding = directory.bind('drive');

    expect(await refusalOf(binding.directory.switchSession('c'))).toBe('limit');
    expect(binding.session.current.id).toBe('a');
  });

  it('says sessions are not available before the runtime attaches', () => {
    const directory = createServeSessionDirectory<TFakeSession>();
    expect(() => directory.listSessions()).toThrow('Sessions are not available yet.');
    expect(() => directory.bind('drive')).toThrow('Sessions are not available yet.');
  });

  it('refuses at the last moment when a prompt opened while the next session was starting', async () => {
    let finishInit: () => void = () => undefined;
    const next = fakeSession('b', () => new Promise<void>((resolve) => (finishInit = resolve)));
    const { directory, pool } = served(fakeSession('a'), STORED(), () => next);
    const cancelled = vi.fn();
    const acquire = pool.acquire.bind(pool);
    vi.spyOn(pool, 'acquire').mockImplementation(async (sessionId) => {
      const lease = await acquire(sessionId);
      return {
        session: lease.session,
        cancel: () => {
          cancelled();
          lease.cancel();
        },
      };
    });
    const binding = directory.bind('drive');

    const switching = binding.directory.switchSession('b');
    await Promise.resolve();
    binding.session.current.activity = 'needs-input'; // a prompt opened while `b` was starting
    finishInit();

    expect(await refusalOf(switching)).toBe('prompt_pending');
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(binding.session.current.id).toBe('a');
  });

  describe('reusing an empty session', () => {
    it('reuses an existing empty session instead of building another', async () => {
      const store = storeOf([
        { id: 'a', outcome: { status: 'valid', record: record('a', '2026-09-01T00:00:00Z') } },
        {
          id: 'empty',
          outcome: {
            status: 'valid',
            record: { ...record('empty', '2026-09-02T00:00:00Z'), messages: [] },
          },
        },
      ]);
      const { directory, buildSession } = served(fakeSession('a'), store);
      const binding = directory.bind('drive');

      await binding.directory.newSession();

      // The stored empty session is resumed (built once, from its own record) rather than a second,
      // unrelated empty session being created beside it.
      expect(buildSession).toHaveBeenCalledWith('empty');
      expect(binding.directory.listSessions().sessions.map((row) => row.id)).toEqual([
        'empty',
        'a',
      ]);
      expect(binding.session.current.id).toBe('empty');
    });

    it('skips an empty session another client is on, and builds fresh', async () => {
      const store = storeOf([
        {
          id: 'empty',
          outcome: {
            status: 'valid',
            record: { ...record('empty', '2026-09-02T00:00:00Z'), messages: [] },
          },
        },
      ]);
      const { directory, buildSession } = served(fakeSession('a'), store);
      const onEmpty = directory.bind('drive');
      await onEmpty.directory.switchSession('empty');
      const binding = directory.bind('drive');

      await binding.directory.newSession();

      expect(buildSession).toHaveBeenCalledWith(undefined);
      expect(binding.session.current.id).toBe('fresh');
    });

    it('builds fresh when every existing session already has messages', async () => {
      const { directory, buildSession } = served(fakeSession('a'), STORED());
      const binding = directory.bind('drive');

      await binding.directory.newSession();

      expect(buildSession).toHaveBeenCalledWith(undefined);
      expect(binding.session.current.id).toBe('fresh');
    });

    it('skips an empty session that is busy, even with no client left on it, and builds fresh', async () => {
      // A background task outlives the client that started it: switch onto the empty session, give
      // it a running task, then release — the pool keeps it live with zero clients, exactly the
      // "/clear then disconnect while a background task runs" scenario.
      const store = storeOf([
        {
          id: 'empty',
          outcome: {
            status: 'valid',
            record: { ...record('empty', '2026-09-02T00:00:00Z'), messages: [] },
          },
        },
      ]);
      const { directory, buildSession } = served(fakeSession('a'), store);
      const onEmpty = directory.bind('drive');
      await onEmpty.directory.switchSession('empty');
      onEmpty.session.current.tasks = [{ id: 't', status: 'running' }];
      onEmpty.release();

      const binding = directory.bind('drive');
      await binding.directory.newSession();

      expect(buildSession).toHaveBeenCalledWith(undefined);
      expect(binding.session.current.id).toBe('fresh');
    });

    describe('with real stores, where a claim may be another process’s', () => {
      const { claimed, emptied, sharedStores, runtimeOver } = realStoresHarness();

      it('builds fresh when the empty session’s claim is held through another store over the same files', async () => {
        const { mine, theirs } = sharedStores([
          record('full', '2026-09-01T00:00:00Z'),
          emptied('empty', '2026-09-02T00:00:00Z'),
        ]);
        claimed.push(theirs.claim('empty'));
        const { directory, buildSession } = runtimeOver(mine, 'full');
        const binding = directory.bind('drive');

        await binding.directory.newSession();

        expect(buildSession).toHaveBeenCalledWith(undefined);
        expect(buildSession).not.toHaveBeenCalledWith('empty');
        expect(binding.session.current.id).toBe('fresh');
        // The other store's claim was never touched: this runtime asked for nothing it holds.
        expect(mine.hasWriter('empty')).toBe(true);
        expect(() => mine.claim('empty')).toThrow();
      });

      it('builds fresh when another live process holds the empty session’s writer marker', async () => {
        const { mine, claims } = sharedStores([
          record('full', '2026-09-01T00:00:00Z'),
          emptied('empty', '2026-09-02T00:00:00Z'),
        ]);
        leaveProcessMarker(claims, 'empty', anotherLiveProcess());
        const { directory, buildSession } = runtimeOver(mine, 'full');
        const binding = directory.bind('drive');

        await binding.directory.newSession();

        expect(buildSession).toHaveBeenCalledWith(undefined);
        expect(binding.session.current.id).toBe('fresh');
      });

      it('lands on the next free empty session when a newer empty one is held elsewhere', async () => {
        const { mine, theirs } = sharedStores([
          record('full', '2026-09-01T00:00:00Z'),
          emptied('free', '2026-09-02T00:00:00Z'),
          emptied('held', '2026-09-03T00:00:00Z'),
        ]);
        claimed.push(theirs.claim('held'));
        const { directory, buildSession } = runtimeOver(mine, 'full');
        const binding = directory.bind('drive');

        await binding.directory.newSession();

        expect(buildSession).toHaveBeenCalledTimes(1);
        expect(buildSession).toHaveBeenCalledWith('free');
        expect(binding.session.current.id).toBe('free');
      });

      it('skips an empty session lent to a child, and takes it again once the lease ends', async () => {
        const { mine } = sharedStores([
          record('full', '2026-09-01T00:00:00Z'),
          emptied('lent', '2026-09-02T00:00:00Z'),
        ]);
        const lease = mine.lend('lent');
        const { directory, buildSession } = runtimeOver(mine, 'full');
        const binding = directory.bind('drive');

        await binding.directory.newSession();
        expect(buildSession).toHaveBeenCalledTimes(1);
        expect(buildSession).toHaveBeenCalledWith(undefined);
        expect(binding.session.current.id).toBe('fresh');

        lease.end();
        const later = directory.bind('drive');
        await later.directory.newSession();
        expect(buildSession).toHaveBeenLastCalledWith('lent');
        expect(later.session.current.id).toBe('lent');
      });

      it('stays on the current empty session when New session is pressed on it, however often', async () => {
        const { mine } = sharedStores([
          record('full', '2026-09-01T00:00:00Z'),
          emptied('current', '2026-09-02T00:00:00Z'),
        ]);
        const { directory, buildSession } = runtimeOver(mine, 'current');
        const binding = directory.bind('drive');

        await binding.directory.newSession();
        await binding.directory.newSession();

        expect(buildSession).not.toHaveBeenCalled();
        expect(binding.session.current.id).toBe('current');
        expect(
          mine
            .list()
            .map((entry) => entry.id)
            .sort(),
        ).toEqual(['current', 'full']);
      });

      it('reuses an empty session this process runs for no client, whose claim is its own', async () => {
        const { mine } = sharedStores([
          record('full', '2026-09-01T00:00:00Z'),
          emptied('parked', '2026-09-02T00:00:00Z'),
        ]);
        const { directory, buildSession } = runtimeOver(mine, 'full');
        const parked = directory.bind('drive');
        await parked.directory.switchSession('parked');
        parked.release();
        expect(buildSession).toHaveBeenCalledTimes(1);

        const binding = directory.bind('drive');
        await binding.directory.newSession();

        expect(buildSession).toHaveBeenCalledTimes(1);
        expect(binding.session.current.id).toBe('parked');
      });
    });
  });

  describe('renaming a session from the list', () => {
    it('does not delete a record when the live session shutdown fails', async () => {
      const store = STORED();
      const activity = { enter: () => () => undefined };
      const { pool, directory } = served(
        fakeSession('a'),
        store,
        (id) => {
          const session = fakeSession(id ?? 'fresh');
          session.shutdown.mockRejectedValue(new Error('save failed'));
          return session;
        },
        { activity, poolActivity: activity },
      );
      const lease = await pool.acquire('b');
      lease.cancel();
      const binding = directory.bind('drive');
      await expect(binding.directory.deleteSession('b')).rejects.toThrow(
        /shutdown could not be confirmed/i,
      );
      expect(store.load('b').status).toBe('valid');
    });

    it('holds admission until a new session has finished initializing', async () => {
      let active = 0;
      let finish!: () => void;
      const ready = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const { directory } = served(
        fakeSession('a'),
        STORED(),
        (id) => fakeSession(id ?? 'fresh', () => ready),
        {
          activity: {
            enter: () => {
              active += 1;
              return () => {
                active -= 1;
              };
            },
          },
        },
      );
      const binding = directory.bind('drive');
      const creating = binding.directory.newSession();
      expect(active).toBe(1);
      finish();
      await creating;
      expect(active).toBe(0);
    });

    it('refuses record mutations while maintenance admission is sealed', async () => {
      const store = STORED();
      const { directory, buildSession } = served(fakeSession('a'), store, undefined, {
        activity: { enter: () => undefined },
      });
      const binding = directory.bind('drive');
      await expect(binding.directory.newSession()).rejects.toThrow('temporarily unavailable');
      await expect(binding.directory.switchSession('b')).rejects.toThrow('temporarily unavailable');
      await expect(binding.directory.renameSession('b', 'Renamed')).rejects.toThrow(
        'temporarily unavailable',
      );
      await expect(binding.directory.deleteSession('b')).rejects.toThrow('temporarily unavailable');
      expect(buildSession).not.toHaveBeenCalled();
      const saved = store.load('b');
      if (saved.status !== 'valid') throw new Error('expected b to remain');
      expect(saved.record.name).not.toBe('Renamed');
    });

    it('persists the new name onto a stored session that is not current', async () => {
      const store = STORED();
      const { directory } = served(fakeSession('a'), store);
      const binding = directory.bind('drive');

      await binding.directory.renameSession('b', 'Renamed');

      const outcome = store.load('b');
      if (outcome.status !== 'valid') throw new Error('expected b to still be readable');
      expect(outcome.record.name).toBe('Renamed');
    });

    it('refuses to rename a session outside this workspace', async () => {
      const store = storeOf([
        {
          id: 'elsewhere',
          outcome: {
            status: 'valid',
            record: record('elsewhere', '2026-09-01T00:00:00Z', '/other'),
          },
        },
      ]);
      const { directory } = served(fakeSession('a'), store);
      const binding = directory.bind('drive');

      await expect(binding.directory.renameSession('elsewhere', 'x')).rejects.toThrow(
        'No session elsewhere in this workspace.',
      );
    });

    it('refuses to rename a session that is live, so its own next persist cannot undo the rename', async () => {
      const store = STORED();
      const { directory } = served(fakeSession('a'), store);
      const onB = directory.bind('drive');
      await onB.directory.switchSession('b');
      const binding = directory.bind('drive');

      await expect(binding.directory.renameSession('b', 'Renamed')).rejects.toThrow(
        /Session b is open now/,
      );
      const outcome = store.load('b');
      if (outcome.status !== 'valid') throw new Error('expected b to still be readable');
      expect(outcome.record.name).toBeUndefined();
    });

    it('refuses to rename the current session through this path too', async () => {
      const { directory } = served(fakeSession('a'), STORED());
      const binding = directory.bind('drive');

      await expect(binding.directory.renameSession('a', 'Renamed')).rejects.toThrow(
        /Session a is open now/,
      );
    });
  });

  describe('deleting a session from the list', () => {
    it('removes a stored session that is not live', async () => {
      const store = STORED();
      const { directory } = served(fakeSession('a'), store);
      const binding = directory.bind('drive');

      await binding.directory.deleteSession('b');

      expect(store.load('b')).toEqual({ status: 'missing' });
      expect(binding.session.current.id).toBe('a');
    });

    it('refuses to delete a session live on another client', async () => {
      const { directory } = served(fakeSession('a'), STORED());
      const onB = directory.bind('drive');
      await onB.directory.switchSession('b');
      const binding = directory.bind('drive');

      expect(await deleteRefusalOf(binding.directory.deleteSession('b'))).toBe('live_elsewhere');
    });

    it('refuses to delete a session that is running a turn', async () => {
      const { directory } = served(fakeSession('a'), STORED());
      const onB = directory.bind('drive');
      await onB.directory.switchSession('b');
      onB.session.current.executing = true;

      expect(await deleteRefusalOf(onB.directory.deleteSession('b'))).toBe('running');
    });

    it('refuses to delete a session with a live background task, even though nothing is "executing"', async () => {
      // The same completeness `SessionPool` itself uses (isSessionBusy): a background task counts
      // as work in progress even when the local activity status is idle and nothing is executing.
      const { directory } = served(fakeSession('a'), STORED());
      const onB = directory.bind('drive');
      await onB.directory.switchSession('b');
      onB.session.current.tasks = [{ id: 't', status: 'running' }];

      expect(await deleteRefusalOf(onB.directory.deleteSession('b'))).toBe('running');
    });

    it('refuses an unknown session', async () => {
      const { directory } = served(fakeSession('a'), STORED());
      const binding = directory.bind('drive');

      expect(await deleteRefusalOf(binding.directory.deleteSession('nope'))).toBe(
        'unknown_session',
      );
    });

    it('switches this binding to another session before deleting the current one', async () => {
      const { directory, buildSession } = served(fakeSession('a'), STORED());
      const binding = directory.bind('drive');
      await binding.directory.switchSession('b');

      await binding.directory.deleteSession('b');

      // 'a' is the primary — still live from the switch away, reused rather than rebuilt.
      expect(buildSession).toHaveBeenCalledTimes(1);
      expect(binding.session.current.id).toBe('a');
      expect(binding.directory.listSessions().sessions.map((row) => row.id)).toEqual(['a']);
    });

    it('starts a fresh session when the deleted current session was the only one', async () => {
      const store = storeOf([
        {
          id: 'only',
          outcome: { status: 'valid', record: record('only', '2026-09-01T00:00:00Z') },
        },
      ]);
      const { directory, buildSession } = served(fakeSession('primary'), store);
      const binding = directory.bind('drive');
      await binding.directory.switchSession('only');

      await binding.directory.deleteSession('only');

      expect(buildSession).toHaveBeenCalledWith(undefined);
      expect(binding.session.current.id).toBe('fresh');
      expect(store.entries.map((entry) => entry.id)).toEqual([]);
    });

    it('closes the session it deletes first, so its record is not written again from here', async () => {
      const b = fakeSession('b');
      const { directory } = served(fakeSession('a'), STORED(), () => b);
      const binding = directory.bind('drive');
      await binding.directory.switchSession('b');
      await binding.directory.switchSession('a');

      await binding.directory.deleteSession('b');

      expect(b.shutdown).toHaveBeenCalled();
    });

    it('refuses to delete the runtime’s first session, which stays open here', async () => {
      const { directory } = served(fakeSession('a'), STORED());
      const binding = directory.bind('drive');
      await binding.directory.switchSession('b');

      expect(await deleteRefusalOf(binding.directory.deleteSession('a'))).toBe('running');
    });

    it('says the runtime’s first session stays open until the runtime stops, not that it will close', async () => {
      const { directory } = served(fakeSession('a'), STORED());
      const binding = directory.bind('drive');
      await binding.directory.switchSession('b');

      const refusal = await binding.directory.deleteSession('a').then(
        () => undefined,
        (reason: unknown) => reason,
      );

      expect(refusal).toMatchObject({
        code: 'running',
        message:
          'This is the session this runtime started with. It stays open until the runtime stops; ' +
          'delete it after that.',
      });
    });

    it('refuses the runtime’s first session before it moves the client that is on it', async () => {
      const store = STORED();
      const { directory, buildSession } = served(fakeSession('a'), store);
      const binding = directory.bind('drive');

      expect(await deleteRefusalOf(binding.directory.deleteSession('a'))).toBe('running');

      expect(binding.session.current.id).toBe('a');
      expect(buildSession).not.toHaveBeenCalled();
      expect(store.entries.map((entry) => entry.id)).toContain('a');
    });

    describe('a session another writer holds', () => {
      const directories: string[] = [];
      afterEach(() => {
        for (const directory of directories.splice(0)) {
          rmSync(directory, { recursive: true, force: true });
        }
      });

      /** A real store over a temp directory, holding the stored sessions `a` and `b`. */
      function realStore(): { store: NodeSessionStore; claims: string } {
        const dir = realpathSync(mkdtempSync(join(tmpdir(), 'serve-directory-')));
        directories.push(dir);
        const store = new NodeSessionStore(dir, { sealing: 'plain' });
        store.save(record('a', '2026-09-01T00:00:00Z'));
        store.save(record('b', '2026-09-02T00:00:00Z'));
        return { store, claims: join(dir, 'claims') };
      }

      async function refusalOfDelete(change: Promise<void>): Promise<unknown> {
        return change.then(
          () => undefined,
          (reason: unknown) => reason,
        );
      }

      it('is refused to rename and to delete with has_writer, naming the process that holds it', async () => {
        const { store, claims } = realStore();
        const holder = anotherLiveProcess();
        leaveProcessMarker(claims, 'b', holder);
        const { directory } = served(fakeSession('a'), store);
        const binding = directory.bind('drive');

        const rename = await binding.directory.renameSession('b', 'renamed').then(
          () => undefined,
          (reason: unknown) => reason,
        );
        expect(rename).toMatchObject({ name: 'SessionChangeRefusal', code: 'has_writer' });
        expect((rename as Error).message).toContain(`pid ${holder.pid}`);

        const deletion = await refusalOfDelete(binding.directory.deleteSession('b'));
        expect(deletion).toMatchObject({ name: 'SessionDeleteRefusal', code: 'has_writer' });
        expect((deletion as Error).message).toContain(`pid ${holder.pid}`);
        expect(store.load('b')).toMatchObject({ status: 'valid', record: { id: 'b' } });
      });

      it('tells a client to come back, not that another writer holds it, while a session of this process is still closing', async () => {
        const { store } = realStore();
        // A session of `b` in this process that has left the pool's live list but not yet let its
        // claim go: the one writer a client can simply wait out.
        const closing = store.claim('b');
        const { directory } = served(fakeSession('a'), store);
        const binding = directory.bind('drive');

        const rename = await binding.directory.renameSession('b', 'renamed').then(
          () => undefined,
          (reason: unknown) => reason,
        );
        expect(rename).toMatchObject({ name: 'SessionChangeRefusal', code: 'still_closing' });

        const deletion = await refusalOfDelete(binding.directory.deleteSession('b'));
        expect(deletion).toMatchObject({ name: 'SessionDeleteRefusal', code: 'running' });
        expect((deletion as Error).message).toBe((rename as Error).message);

        closing.release();
        await binding.directory.deleteSession('b');
        expect(store.load('b')).toEqual({ status: 'missing' });
      });

      it('names the child of a lent fork the same way, and lets go once the lease ends', async () => {
        const { store, claims } = realStore();
        const lease = store.lend('b');
        const { directory } = served(fakeSession('a'), store);
        const binding = directory.bind('drive');

        // The child has not taken the marker over yet: a subagent this process started holds it.
        const early = await binding.directory.renameSession('b', 'renamed').then(
          () => undefined,
          (reason: unknown) => reason,
        );
        expect(early).toMatchObject({ code: 'has_writer' });
        expect((early as Error).message).toContain('subagent this process started');

        // The child took it over: the refusal names its pid.
        const child = anotherLiveProcess();
        leaveProcessMarker(
          claims,
          'b',
          child,
          createHash('sha256').update(lease.nonce).digest('hex'),
        );
        const deletion = await refusalOfDelete(binding.directory.deleteSession('b'));
        expect(deletion).toMatchObject({ code: 'has_writer' });
        expect((deletion as Error).message).toContain(`pid ${child.pid}`);

        lease.end();
        await binding.directory.deleteSession('b');
        expect(store.load('b')).toEqual({ status: 'missing' });
      });
    });

    describe('the session a client moves to when it deletes the one it is on, with real stores', () => {
      const { claimed, sharedStores, runtimeOver } = realStoresHarness();

      /** A client of the runtime, on session `id` already. */
      async function clientOn(directory: ReturnType<typeof runtimeOver>['directory'], id: string) {
        const binding = directory.bind('drive');
        await binding.directory.switchSession(id);
        return binding;
      }

      const holders: readonly (readonly [
        string,
        (stores: ReturnType<typeof sharedStores>) => void,
      ])[] = [
        [
          'another store instance over the same files',
          ({ theirs }) => {
            claimed.push(theirs.claim('held'));
          },
        ],
        [
          'the writer marker of another live process',
          ({ claims }) => {
            leaveProcessMarker(claims, 'held', anotherLiveProcess());
          },
        ],
        [
          'a child the record is lent to',
          ({ mine }) => {
            mine.lend('held');
          },
        ],
      ];

      it.each(holders)(
        'skips a newer session held by %s and moves to the next free one',
        async (_holder, hold) => {
          const stores = sharedStores([
            record('primary', '2026-09-01T00:00:00Z'),
            record('current', '2026-09-02T00:00:00Z'),
            record('free', '2026-09-03T00:00:00Z'),
            record('held', '2026-09-04T00:00:00Z'),
          ]);
          hold(stores);
          const { directory, buildSession } = runtimeOver(stores.mine, 'primary');
          const binding = await clientOn(directory, 'current');

          await binding.directory.deleteSession('current');

          expect(buildSession).toHaveBeenLastCalledWith('free');
          expect(buildSession).not.toHaveBeenCalledWith('held');
          expect(binding.session.current.id).toBe('free');
          expect(stores.mine.load('current')).toEqual({ status: 'missing' });
          // Nothing was asked of the holder: its claim and its record are as they were.
          expect(stores.mine.hasWriter('held')).toBe(true);
          expect(stores.mine.load('held')).toMatchObject({ status: 'valid' });
        },
      );

      it('starts a fresh session, and still deletes, when every other session is held elsewhere', async () => {
        const { mine, theirs, claims } = sharedStores([
          record('current', '2026-09-02T00:00:00Z'),
          record('held-by-store', '2026-09-03T00:00:00Z'),
          record('held-by-process', '2026-09-04T00:00:00Z'),
        ]);
        claimed.push(theirs.claim('held-by-store'));
        leaveProcessMarker(claims, 'held-by-process', anotherLiveProcess());
        const { directory, buildSession } = runtimeOver(mine, 'primary');
        const binding = await clientOn(directory, 'current');

        await binding.directory.deleteSession('current');

        expect(buildSession).toHaveBeenLastCalledWith(undefined);
        expect(binding.session.current.id).toBe('fresh');
        expect(mine.load('current')).toEqual({ status: 'missing' });
        for (const id of ['held-by-store', 'held-by-process']) {
          expect(mine.hasWriter(id)).toBe(true);
          expect(mine.load(id)).toMatchObject({ status: 'valid' });
        }
      });

      it('takes a session lent to a child again once the lease ends', async () => {
        const { mine } = sharedStores([
          record('primary', '2026-09-01T00:00:00Z'),
          record('current', '2026-09-02T00:00:00Z'),
          record('free', '2026-09-03T00:00:00Z'),
          record('lent', '2026-09-04T00:00:00Z'),
        ]);
        const lease = mine.lend('lent');
        const { directory, buildSession } = runtimeOver(mine, 'primary');
        const binding = await clientOn(directory, 'current');

        await binding.directory.deleteSession('current');
        expect(binding.session.current.id).toBe('free');

        lease.end();
        await binding.directory.deleteSession('free');
        expect(buildSession).toHaveBeenLastCalledWith('lent');
        expect(binding.session.current.id).toBe('lent');
        expect(mine.load('free')).toEqual({ status: 'missing' });
      });

      it('still moves to a newer session this runtime runs for another client, whose claim is its own', async () => {
        const { mine } = sharedStores([
          record('primary', '2026-09-01T00:00:00Z'),
          record('current', '2026-09-02T00:00:00Z'),
          record('shared', '2026-09-03T00:00:00Z'),
        ]);
        const { directory, buildSession } = runtimeOver(mine, 'primary');
        await clientOn(directory, 'shared');
        const binding = await clientOn(directory, 'current');
        expect(mine.hasWriter('shared')).toBe(true);

        await binding.directory.deleteSession('current');

        expect(binding.session.current.id).toBe('shared');
        // `shared` was joined where it runs, not built again.
        expect(buildSession.mock.calls).toEqual([['shared'], ['current']]);
        expect(
          binding.directory.listSessions().sessions.find((row) => row.id === 'shared'),
        ).toMatchObject({ live: true, clients: 2 });
        expect(mine.load('current')).toEqual({ status: 'missing' });
      });

      it('deletes a session that is not current without choosing another, whatever is held', async () => {
        const { mine, theirs } = sharedStores([
          record('primary', '2026-09-01T00:00:00Z'),
          record('current', '2026-09-02T00:00:00Z'),
          record('victim', '2026-09-03T00:00:00Z'),
          record('held', '2026-09-04T00:00:00Z'),
        ]);
        claimed.push(theirs.claim('held'));
        const { directory, buildSession } = runtimeOver(mine, 'primary');
        const binding = await clientOn(directory, 'current');

        await binding.directory.deleteSession('victim');

        expect(buildSession.mock.calls).toEqual([['current']]);
        expect(binding.session.current.id).toBe('current');
        expect(mine.load('victim')).toEqual({ status: 'missing' });
        expect(mine.hasWriter('held')).toBe(true);
      });
    });
  });
});
