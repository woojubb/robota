/**
 * The approvals that runs and channel messages raise, followed by the events that announce them. Ask
 * before the work that raises one starts: an approval announced earlier is not told again.
 */
import type { IApprovalRegistry } from '../goals/approvals.js';
import type { GoalBook } from '../goals/book.js';
import type { IFeedItem } from '../goals/types.js';

type TAnnouncing = Pick<IApprovalRegistry, 'onRegistered'>;

/** The next approval, from the moment it can be answered. */
export function nextApproval(approvals: TAnnouncing): Promise<IFeedItem> {
  return new Promise((resolve) => approvals.onRegistered(resolve));
}

/**
 * The next approval of a goal, once its goal is recorded as waiting too: a run writes that only after
 * the approval can be answered, so the approval alone does not say it.
 */
export function nextWaitingGoal(agent: {
  readonly goals: GoalBook;
  readonly approvals: TAnnouncing;
}): Promise<IFeedItem> {
  const { goals, approvals } = agent;
  return new Promise((resolve) => {
    let asked: IFeedItem | undefined;
    approvals.onRegistered((item) => {
      asked ??= item;
    });
    const setWaiting = goals.setWaiting.bind(goals);
    goals.setWaiting = async (goalId, waiting) => {
      await setWaiting(goalId, waiting);
      if (waiting && asked?.goalId === goalId) resolve(asked);
    };
  });
}
