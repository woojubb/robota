import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { GoalBook, GoalRefusedError } from '../book.js';
import { expect, it, vi } from 'vitest';

import { createApprovalCancellations } from '../cancellations.js';
import { createApprovalRegistry } from '../approvals.js';
import { createStateFiles } from '../../base/host/node/state-files.js';
import { createSharedFeedStore } from '../feed-store.js';
import { createMemoryGoalStore } from '../../testing/goals-memory-store.js';
import { startHarness } from '../../testing/harness.js';
import { createLockWaits } from '../../testing/lock-waits.js';

const refuse = (reason: string): GoalRefusedError => new GoalRefusedError(reason);

it('refuses an action if its recorded approval was removed before handoff', async () => {
  if (process.platform === 'win32') return;
  const root = mkdtempSync(join(tmpdir(), 'approval-trim-'));
  const store = createSharedFeedStore(createStateFiles(root, { tighten: false }));
  const book = new GoalBook({ store });
  const cancellations = createApprovalCancellations(createStateFiles(root, { tighten: false }));
  const approvals = createApprovalRegistry(book, { cancellations });
  const resolvePermission = vi.fn();
  try {
    const notices = Object.fromEntries(
      Array.from({ length: 500 }, (_, index) => {
        const id = `feed-notice${index}`;
        return [
          id,
          {
            id,
            at: '2999-01-01T00:00:00.000Z',
            kind: 'notice',
            title: 'Notice',
            body: '',
            dismissed: false,
          },
        ];
      }),
    );
    writeFileSync(join(root, 'goals', 'feed.json'), JSON.stringify(notices));
    const item = await book.post({
      kind: 'approval',
      title: 'Action',
      body: '',
      approval: { tool: 'ConnectorAct', detail: 'Send the message', state: 'pending' },
    });
    approvals.register(item, {
      session: { resolvePermission },
      promptId: 'prompt',
      recordAnswer: async () => {
        const recorded = await book.setApproval(item.id, 'approved');
        await store.putFeedItem({
          id: 'feed-another',
          at: '2999-01-02T00:00:00.000Z',
          kind: 'notice',
          title: 'Another',
          body: '',
          dismissed: false,
        });
        return recorded;
      },
    });
    // A request the approval cannot honour is a refusal, which the API answers as a bad request.
    await expect(approvals.answer(item.id, true)).rejects.toThrow(GoalRefusedError);
    await expect(approvals.answer(item.id, true)).rejects.toThrow(
      /no longer waiting|no longer in the feed/u,
    );
    await approvals.settleFailed();
    expect(resolvePermission).toHaveBeenCalledWith('prompt', false);
    expect(resolvePermission).not.toHaveBeenCalledWith('prompt', true);
    expect(await book.feedItem(item.id)).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);

it('hands off an approved decision while its durable intent is protected', async () => {
  if (process.platform === 'win32') return;
  const root = mkdtempSync(join(tmpdir(), 'approval-handoff-'));
  const book = new GoalBook({
    store: createSharedFeedStore(createStateFiles(root, { tighten: false })),
  });
  const cancellations = createApprovalCancellations(createStateFiles(root, { tighten: false }));
  const approvals = createApprovalRegistry(book, { cancellations });
  try {
    const item = await book.post({
      kind: 'approval',
      title: 'Action',
      body: '',
      approval: { tool: 'ConnectorAct', detail: 'Send the message', state: 'pending' },
    });
    let observed = false;
    approvals.register(item, {
      session: {
        resolvePermission: (_id, allowed) => {
          if (allowed !== true) return;
          expect(cancellations.list()[0]?.phase).toBe('authorized');
          const competing = createStateFiles(root, { tighten: false }).tryLock(
            'feed-write',
            refuse,
          );
          try {
            expect(competing).toBeUndefined();
          } finally {
            competing?.release();
          }
          observed = true;
        },
      },
      promptId: 'prompt',
      recordAnswer: async () => book.setApproval(item.id, 'approved'),
    });
    expect((await approvals.answer(item.id, true)).approval?.state).toBe('approved');
    expect(observed).toBe(true);
    expect(cancellations.list()).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);

it('refuses an answer cancelled while authorization waits for the feed lock', async () => {
  if (process.platform === 'win32') return;
  const root = mkdtempSync(join(tmpdir(), 'approval-lock-'));
  const book = new GoalBook({
    store: createSharedFeedStore(createStateFiles(root, { tighten: false })),
  });
  const waits = createLockWaits();
  const cancellations = createApprovalCancellations(
    createStateFiles(root, { tighten: false, sleep: waits.sleep }),
  );
  const approvals = createApprovalRegistry(book, { cancellations });
  const resolvePermission = vi.fn();
  let release!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const written = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let answer: Promise<unknown> | undefined;
  let lock: { release(): void } | undefined;
  try {
    const item = await book.post({
      kind: 'approval',
      title: 'Action',
      body: '',
      approval: { tool: 'ConnectorAct', detail: 'Send the message', state: 'pending' },
    });
    approvals.register(item, {
      session: { resolvePermission },
      promptId: 'prompt',
      recordAnswer: async () => {
        const recorded = await book.setApproval(item.id, 'approved');
        reached();
        await gate;
        return recorded;
      },
    });
    answer = approvals.answer(item.id, true).catch((error: unknown) => error);
    await written;
    lock = createStateFiles(root, { tighten: false }).tryLock('feed-write', refuse);
    expect(lock).toBeDefined();
    waits.hold();
    release();
    await waits.askedBy(answer);
    approvals.release(item.id);
    expect(cancellations.list()[0]?.phase).toBe('pending');
    lock!.release();
    lock = undefined;
    waits.release();
    expect(await answer).toBeInstanceOf(Error);
    await approvals.settleFailed();
    expect(resolvePermission).not.toHaveBeenCalledWith('prompt', true);
    expect((await book.feedItem(item.id))?.approval?.state).toBe('expired');
  } finally {
    lock?.release();
    waits.release();
    release();
    await Promise.allSettled(answer === undefined ? [] : [answer]);
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);

it('recovers an answer interrupted after its feed write and before handoff', async () => {
  if (process.platform === 'win32') return;
  const root = mkdtempSync(join(tmpdir(), 'approval-interrupted-'));
  const book = new GoalBook({
    store: createSharedFeedStore(createStateFiles(root, { tighten: false })),
  });
  const cancellations = createApprovalCancellations(createStateFiles(root, { tighten: false }));
  const approvals = createApprovalRegistry(book, { cancellations });
  let release!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const written = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const resolvePermission = vi.fn();
  let answer: Promise<unknown> | undefined;
  let restarted: Awaited<ReturnType<typeof startHarness>> | undefined;
  try {
    const item = await book.post({
      kind: 'approval',
      title: 'Action',
      body: '',
      approval: { tool: 'ConnectorAct', detail: 'Send the message', state: 'pending' },
    });
    approvals.register(item, {
      session: { resolvePermission },
      promptId: 'prompt',
      recordAnswer: async () => {
        const recorded = await book.setApproval(item.id, 'approved');
        reached();
        await gate;
        return recorded;
      },
    });
    answer = approvals.answer(item.id, true).catch((error: unknown) => error);
    await written;
    expect(cancellations.list()[0]?.phase).toBe('pending');
    await approvals.restore();
    expect((await book.feedItem(item.id))?.approval?.state).toBe('approved');

    // A new host sees the durable in-flight answer that the stopped process left behind.
    restarted = await startHarness({ stateDir: root });
    expect((await restarted.capabilities.goals.feedItem(item.id))?.approval?.state).toBe('expired');
    const stopping = approvals.shutdown();
    release();
    await stopping;
    expect(await answer).toBeInstanceOf(Error);
    expect(resolvePermission).not.toHaveBeenCalledWith('prompt', true);
  } finally {
    release();
    await Promise.allSettled(answer === undefined ? [] : [answer]);
    await restarted?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);

it('preserves an authorized answer when its intent cleanup needs a restart', async () => {
  if (process.platform === 'win32') return;
  const root = mkdtempSync(join(tmpdir(), 'approval-authorized-'));
  const book = new GoalBook({
    store: createSharedFeedStore(createStateFiles(root, { tighten: false })),
  });
  const cancellations = createApprovalCancellations(createStateFiles(root, { tighten: false }));
  const approvals = createApprovalRegistry(book, { cancellations });
  const resolvePermission = vi.fn();
  let restarted: Awaited<ReturnType<typeof startHarness>> | undefined;
  try {
    const item = await book.post({
      kind: 'approval',
      title: 'Action',
      body: '',
      approval: { tool: 'ConnectorAct', detail: 'Send the message', state: 'pending' },
    });
    approvals.register(item, {
      session: { resolvePermission },
      promptId: 'prompt',
      recordAnswer: async () => book.setApproval(item.id, 'approved'),
    });
    const finish = vi
      .spyOn(cancellations, 'finish')
      .mockRejectedValueOnce(new Error('cleanup unavailable'));
    expect((await approvals.answer(item.id, true)).approval?.state).toBe('approved');
    expect(resolvePermission).toHaveBeenCalledWith('prompt', true);
    expect(cancellations.list()[0]?.phase).toBe('authorized');
    finish.mockRestore();
    restarted = await startHarness({ stateDir: root });
    expect((await restarted.capabilities.goals.feedItem(item.id))?.approval?.state).toBe(
      'approved',
    );
    expect(cancellations.list()).toEqual([]);
  } finally {
    await restarted?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);

it('recovers a cancellation that could not update the feed during shutdown', async () => {
  if (process.platform === 'win32') return;
  const root = mkdtempSync(join(tmpdir(), 'approval-cancellation-'));
  const book = new GoalBook({
    store: createSharedFeedStore(createStateFiles(root, { tighten: false })),
  });
  const cancellations = createApprovalCancellations(createStateFiles(root, { tighten: false }));
  const approvals = createApprovalRegistry(book, { cancellations });
  let release!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const written = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let answer: Promise<unknown> | undefined;
  let stopping: Promise<void> | undefined;
  let restarted: Awaited<ReturnType<typeof startHarness>> | undefined;
  const resolvePermission = vi.fn();
  try {
    const item = await book.post({
      kind: 'approval',
      title: 'Action',
      body: '',
      approval: { tool: 'ConnectorAct', detail: 'Send the message', state: 'pending' },
    });
    approvals.register(item, {
      session: { resolvePermission },
      promptId: 'prompt',
      recordAnswer: async () => {
        const recorded = await book.setApproval(item.id, 'approved');
        reached();
        await gate;
        return recorded;
      },
    });
    const unavailable = vi
      .spyOn(book, 'cancelApproval')
      .mockRejectedValue(new Error('feed locked'));
    answer = approvals.answer(item.id, true).catch((error: unknown) => error);
    await written;
    stopping = approvals.shutdown();
    expect(cancellations.list()).toHaveLength(1);
    expect(statSync(join(root, 'approval-cancellations', `${item.id}.json`)).mode & 0o777).toBe(
      0o600,
    );
    release();
    await stopping;
    expect(await answer).toBeInstanceOf(Error);
    expect(resolvePermission).not.toHaveBeenCalledWith('prompt', true);
    expect((await book.feedItem(item.id))?.approval?.state).toBe('approved');
    unavailable.mockRestore();

    restarted = await startHarness({ stateDir: root });
    expect((await restarted.capabilities.goals.feedItem(item.id))?.approval?.state).toBe('expired');
    expect(cancellations.list()).toEqual([]);
  } finally {
    release();
    await Promise.allSettled([
      ...(answer === undefined ? [] : [answer]),
      ...(stopping === undefined ? [] : [stopping]),
    ]);
    await restarted?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);

it('refuses an approval that nothing waits on as a refusal, and leaves a failure to be a failure', async () => {
  const book = new GoalBook({ store: createMemoryGoalStore() });
  const approvals = createApprovalRegistry(book);
  await expect(approvals.answer('feed-nothing', true)).rejects.toBeInstanceOf(GoalRefusedError);
  await expect(approvals.answer('feed-nothing', false)).rejects.toThrow(
    'This approval is no longer waiting',
  );
});
