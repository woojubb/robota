/**
 * The approvals waiting for the person, whatever raised them: a goal run in the background or a
 * message from a channel. Each waits on one session's prompt and shows in the feed; the person's
 * answer, from the page or as a channel's structured action, resolves exactly that prompt.
 */
import { GoalRefusedError } from './book.js';

import type { GoalBook } from './book.js';
import type { IFeedItem } from './types.js';
import type { IApprovalCancellations, IApprovalIdentity } from './cancellations.js';
import type { TRuns } from './run-list.js';
import type { TPersonalSession } from '../base/sessions/agent.js';

export interface IPendingApproval {
  readonly session: Pick<TPersonalSession, 'resolvePermission'>;
  readonly promptId: string;
  /** The goal waiting on it, when a goal raised it. */
  readonly goalId?: string;
  /**
   * Record the person's answer before the session hears it.
   */
  readonly recordAnswer: (approve: boolean) => Promise<IFeedItem>;
}

export interface IApprovalRegistry {
  /** Prevent an approval being mistaken for an orphan while it is being posted. */
  preparing(): () => void;
  register(item: IFeedItem, entry: IPendingApproval): void;
  /** Remove an approval nobody can answer any more; true when it was still waiting. */
  release(feedId: string): boolean;
  waitingFor(goalId: string): boolean;
  answer(feedId: string, approve: boolean): Promise<IFeedItem>;
  /** Retry expiration of approvals whose answer could not be recorded. */
  settleFailed(): Promise<void>;
  /** Reconcile durable cancellations before recovering abandoned work. */
  restore(): Promise<void>;
  /** Cancel and drain answers owned by a session that is stopping. */
  cancelSession(session: IPendingApproval['session']): Promise<void>;
  /** Prevent new answers and drain all in-flight approval records. */
  shutdown(): Promise<void>;
  /** Called with each new approval, such as to tell the person on their channels. */
  onRegistered(listener: (item: IFeedItem) => void): void;
}

/** The agents that share the state folder, one of which may be the one an approval waits in. */
export interface IApprovalAgents {
  /** Whether another live agent shares the state. */
  others(): boolean;
  /** Does the work only when no other agent shares the state; says whether it did. */
  whenAlone(work: () => Promise<void>): Promise<boolean>;
}

export interface IApprovalRegistryOptions {
  /**
   * What an approval nothing here waits on is judged by before it is expired: the agents sharing the
   * state, and the runs in progress here, one of which may still be preparing it. Absent, no other agent
   * shares the state, and such an approval is expired with its goal left as it is.
   */
  readonly orphans?: {
    readonly agents: IApprovalAgents;
    readonly runs: Pick<TRuns, 'owns'>;
  };
  /** Durable intents, so a cancellation survives a feed lock or an interrupted shutdown. */
  readonly cancellations?: IApprovalCancellations;
}

export function createApprovalRegistry(
  book: GoalBook,
  options: IApprovalRegistryOptions = {},
): IApprovalRegistry {
  const { orphans, cancellations } = options;
  type TExpected = IApprovalIdentity;
  const pending = new Map<
    string,
    { readonly entry: IPendingApproval; readonly expected: TExpected }
  >();
  const answering = new Map<
    string,
    {
      readonly entry: IPendingApproval;
      readonly expected: TExpected;
      cancelled: boolean;
      readonly done: Promise<void>;
    }
  >();
  const stoppingSessions = new WeakSet<object>();
  let closing = false;
  const failed = new Map<string, TExpected>();
  const attempts = new Map<string, Promise<void>>();
  const matches = (item: IFeedItem, expected: TExpected): boolean =>
    item.id === expected.id &&
    item.goalId === expected.goalId &&
    item.runId === expected.runId &&
    item.approval?.tool === expected.tool &&
    item.approval.detail === expected.detail;
  const expireFailed = (expected: TExpected): void => {
    failed.set(expected.id, expected);
    try {
      cancellations?.mark(expected);
    } catch {
      // A failed intent is retried before shutdown or any later work.
    }
    if (attempts.has(expected.id)) return;
    const attempt = (async () => {
      cancellations?.mark(expected);
      await book.cancelApproval(expected.id, expected);
      await cancellations?.finish(expected);
      failed.delete(expected.id);
    })()
      .catch(() => undefined)
      .finally(() => attempts.delete(expected.id));
    attempts.set(expected.id, attempt);
  };
  const settleFailed = async (): Promise<void> => {
    for (const expected of failed.values()) expireFailed(expected);
    await Promise.all([...attempts.values()]);
    // If feed repair is unavailable, a durable intent must survive shutdown.
    for (const expected of failed.values()) cancellations?.mark(expected);
  };
  const restore = async (): Promise<void> => {
    for (const expected of cancellations?.list() ?? []) {
      if (answering.has(expected.id)) continue;
      if (expected.phase === 'authorized') await cancellations?.finish(expected);
      else failed.set(expected.id, expected);
    }
    await settleFailed();
    if (failed.size > 0) throw new Error('Approval cancellations could not be recovered');
  };
  const stillPreparing = (): GoalRefusedError =>
    new GoalRefusedError('This approval is still being prepared; try again');
  const inAnotherAgent = (): GoalRefusedError =>
    new GoalRefusedError('This approval is waiting in another agent; answer it there');
  /**
   * Put the goal of an approval nothing here waits on back to being due, and only as the one agent on the
   * state: what an earlier stop left of the cancellations is settled first, and a goal whose run is in
   * progress here is still preparing its approval.
   */
  const recoverOrphan = async (
    item: IFeedItem,
    { agents, runs }: NonNullable<IApprovalRegistryOptions['orphans']>,
  ): Promise<void> => {
    const recovered = await agents.whenAlone(async () => {
      await restore();
      if (item.goalId !== undefined && runs.owns(item.goalId)) throw stillPreparing();
      if (item.goalId !== undefined) await book.recoverGoal(item.goalId);
    });
    if (!recovered) throw inAnotherAgent();
  };
  let posting = 0;
  const listeners: ((item: IFeedItem) => void)[] = [];
  return {
    preparing() {
      posting += 1;
      let complete = false;
      return () => {
        if (complete) return;
        complete = true;
        posting -= 1;
      };
    },
    register(item, entry) {
      if (closing || stoppingSessions.has(entry.session)) throw new Error('The agent is stopping');
      if (item.approval?.state !== 'pending') throw new Error('The approval is not pending');
      pending.set(item.id, {
        entry,
        expected: {
          id: item.id,
          goalId: item.goalId,
          runId: item.runId,
          tool: item.approval.tool,
          detail: item.approval.detail,
        },
      });
      for (const listener of listeners) {
        try {
          listener(item);
        } catch {
          // allow-fallback: telling the person elsewhere must never keep the approval from waiting.
        }
      }
    },
    release: (feedId) => {
      const found = pending.get(feedId);
      if (found !== undefined) {
        pending.delete(feedId);
        expireFailed(found.expected);
        return true;
      }
      const flight = answering.get(feedId);
      if (flight !== undefined) {
        flight.cancelled = true;
        expireFailed(flight.expected);
      }
      return false;
    },
    waitingFor: (goalId) => [...pending.values()].some(({ entry }) => entry.goalId === goalId),
    async answer(feedId, approve) {
      if (closing) throw new GoalRefusedError('The agent is stopping');
      const found = pending.get(feedId);
      if (found === undefined) {
        if (answering.has(feedId))
          throw new GoalRefusedError('This approval is being answered; try again');
        const item = await book.feedItem(feedId);
        if (item?.approval?.state === 'pending') {
          if (posting > 0) throw stillPreparing();
          if (orphans?.agents.others() === true) throw inAnotherAgent();
          if (orphans !== undefined) await recoverOrphan(item, orphans);
          const current = await book.feedItem(feedId);
          return current?.approval?.state === 'pending'
            ? book.setApproval(feedId, 'expired')
            : (current ?? item);
        }
        throw new GoalRefusedError('This approval is no longer waiting');
      }
      const { entry: waiting, expected } = found;
      pending.delete(feedId);
      if (stoppingSessions.has(waiting.session)) {
        waiting.session.resolvePermission(waiting.promptId, false);
        expireFailed(expected);
        throw new GoalRefusedError('The approval is no longer waiting');
      }
      let finish!: () => void;
      const done = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const flight = { entry: waiting, expected, cancelled: false, done };
      answering.set(feedId, flight);
      let handedOff = false;
      try {
        // Recovery can distinguish an answer still being recorded from an authorized handoff.
        cancellations?.mark(expected);
        const recorded = await waiting.recordAnswer(approve);
        if (flight.cancelled || closing) throw new GoalRefusedError('The approval was cancelled');
        if (
          !matches(recorded, expected) ||
          recorded.approval?.state !== (approve ? 'approved' : 'denied')
        )
          throw new GoalRefusedError('The recorded approval differs from the displayed action');
        const handoff = (): void => {
          if (flight.cancelled || closing) throw new GoalRefusedError('The approval was cancelled');
          answering.delete(feedId);
          handedOff = true;
          waiting.session.resolvePermission(waiting.promptId, approve);
        };
        if (cancellations === undefined) handoff();
        else
          await cancellations.authorize(
            expected,
            approve ? 'approved' : 'denied',
            () => !flight.cancelled && !closing,
            handoff,
          );
        try {
          await cancellations?.finish(expected);
        } catch {
          // An authorized intent preserves the answer for reconciliation on restart.
        }
        return recorded;
      } catch (error) {
        if (!handedOff) {
          waiting.session.resolvePermission(waiting.promptId, false);
          expireFailed(expected);
        }
        throw error;
      } finally {
        answering.delete(feedId);
        finish();
      }
    },
    settleFailed,
    restore,
    async cancelSession(session) {
      stoppingSessions.add(session);
      for (const [id, found] of pending) {
        if (found.entry.session !== session) continue;
        pending.delete(id);
        found.entry.session.resolvePermission(found.entry.promptId, false);
        expireFailed(found.expected);
      }
      const active = [...answering.values()].filter((flight) => flight.entry.session === session);
      for (const flight of active) {
        flight.cancelled = true;
        expireFailed(flight.expected);
      }
      await Promise.all(active.map((flight) => flight.done));
    },
    async shutdown() {
      closing = true;
      for (const [id, found] of pending) {
        pending.delete(id);
        found.entry.session.resolvePermission(found.entry.promptId, false);
        expireFailed(found.expected);
      }
      const active = [...answering.values()];
      for (const flight of active) {
        flight.cancelled = true;
        expireFailed(flight.expected);
      }
      await Promise.all(active.map((flight) => flight.done));
      await settleFailed();
    },
    onRegistered(listener) {
      listeners.push(listener);
    },
  };
}
