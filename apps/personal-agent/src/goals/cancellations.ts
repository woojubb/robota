/** Durable cancellation intents survive a feed lock or an interrupted shutdown. */
import { GoalRefusedError } from './book.js';
import { createFileGoalStore } from './file-store.js';

import type { IStateFiles } from '../base/host/host.js';

export interface IApprovalIdentity {
  readonly id: string;
  readonly goalId: string | undefined;
  readonly runId: string | undefined;
  readonly tool: string;
  readonly detail: string;
}

export interface IApprovalCancellations {
  mark(expected: IApprovalIdentity): void;
  authorize(
    expected: IApprovalIdentity,
    state: 'approved' | 'denied',
    stillWaiting: () => boolean,
    handoff: () => void,
  ): Promise<void>;
  list(): readonly IApprovalIntent[];
  finish(expected: IApprovalIdentity): Promise<void>;
}

export interface IApprovalIntent extends IApprovalIdentity {
  readonly phase: 'pending' | 'authorized';
}

const FEED_ID = /^feed-[a-z0-9]{1,40}$/u;

function parse(value: unknown): IApprovalIntent {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Invalid cancellation');
  const item = value as Record<string, unknown>;
  if (
    typeof item['id'] !== 'string' ||
    !FEED_ID.test(item['id']) ||
    (item['goalId'] !== undefined && typeof item['goalId'] !== 'string') ||
    (item['runId'] !== undefined && typeof item['runId'] !== 'string') ||
    typeof item['tool'] !== 'string' ||
    typeof item['detail'] !== 'string' ||
    (item['phase'] !== undefined && item['phase'] !== 'pending' && item['phase'] !== 'authorized')
  )
    throw new Error('Invalid cancellation');
  return {
    id: item['id'],
    goalId: item['goalId'],
    runId: item['runId'],
    tool: item['tool'],
    detail: item['detail'],
    phase: item['phase'] ?? 'pending',
  };
}

export function createApprovalCancellations(root: IStateFiles): IApprovalCancellations {
  const records = root.folder('approval-cancellations', { lazy: true });
  const withFeedLock = root.lock(
    '.feed-write.lock',
    'The feed',
    (reason) => new GoalRefusedError(reason),
  );
  const goals = root.folder('goals');
  const feed = createFileGoalStore(goals);
  const nameOf = (id: string): string => {
    if (!FEED_ID.test(id)) throw new Error('Invalid approval id');
    return `${id}.json`;
  };
  const read = (name: string): IApprovalIntent | undefined => {
    try {
      const text = records.read(name);
      return text === undefined ? undefined : parse(JSON.parse(text));
    } catch {
      throw new Error('An approval cancellation cannot be read');
    }
  };
  const same = (a: IApprovalIdentity, b: IApprovalIdentity): boolean =>
    a.id === b.id &&
    a.goalId === b.goalId &&
    a.runId === b.runId &&
    a.tool === b.tool &&
    a.detail === b.detail;
  const write = (expected: IApprovalIdentity, phase: IApprovalIntent['phase']): void => {
    records.write(nameOf(expected.id), `${JSON.stringify({ ...expected, phase })}\n`);
  };
  const syncFeed = (): void => {
    if (goals.exists('feed.json')) goals.flush('feed.json');
    else goals.flush();
  };
  return {
    mark(expected) {
      records.ensure();
      const existing = read(nameOf(expected.id));
      if (existing !== undefined && !same(existing, expected))
        throw new GoalRefusedError('The approval cancellation changed');
      if (existing?.phase !== 'pending') write(expected, 'pending');
    },
    async authorize(expected, state, stillWaiting, handoff) {
      await withFeedLock(async () => {
        const existing = read(nameOf(expected.id));
        if (!stillWaiting()) throw new GoalRefusedError('The approval was cancelled');
        if (existing === undefined || !same(existing, expected) || existing.phase !== 'pending')
          throw new GoalRefusedError('The approval intent changed');
        const item = await feed.getFeedItem(expected.id);
        if (!stillWaiting()) throw new GoalRefusedError('The approval was cancelled');
        if (item === undefined)
          throw new GoalRefusedError('The recorded approval is no longer in the feed');
        if (
          item?.id !== expected.id ||
          item.goalId !== expected.goalId ||
          item.runId !== expected.runId ||
          item.approval?.tool !== expected.tool ||
          item.approval.detail !== expected.detail ||
          item.approval.state !== state
        )
          throw new GoalRefusedError('The recorded approval changed');
        syncFeed();
        write(expected, 'authorized');
        handoff();
      });
    },
    list() {
      try {
        return records
          .list()
          .filter((name) => name.endsWith('.json'))
          .map((name) => {
            const item = read(name);
            if (item === undefined || name !== `${item.id}.json`)
              throw new Error('Invalid cancellation');
            return item;
          });
      } catch {
        throw new Error('Approval cancellations cannot be read');
      }
    },
    async finish(expected) {
      await withFeedLock(async () => {
        const name = nameOf(expected.id);
        const existing = read(name);
        if (existing === undefined) return;
        if (!same(existing, expected))
          throw new GoalRefusedError('The approval cancellation changed');
        await feed.listFeed(0);
        syncFeed();
        records.remove(name);
      });
    },
  };
}
