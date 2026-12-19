/**
 * An approval still pending in the feed that nothing in this agent waits on: the registry refuses it
 * while another agent may be the one waiting or its goal's run is still preparing it here, and otherwise
 * puts the goal back to being due and expires the approval, never approving it.
 */
import { describe, expect, it, vi } from 'vitest';

import { GoalBook, GoalRefusedError } from '../book.js';
import { createApprovalRegistry } from '../approvals.js';
import { createMemoryGoalStore } from '../../testing/goals-memory-store.js';

async function orphaned(options: { others?: boolean; alone?: boolean; running?: boolean } = {}) {
  const book = new GoalBook({ store: createMemoryGoalStore() });
  const goal = await book.create({ title: 'A note', instructions: 'Create a note.' });
  const item = await book.post({
    kind: 'approval',
    goalId: goal.id,
    title: 'Action',
    body: '',
    approval: { tool: 'ConnectorAct', detail: 'Create the note', state: 'pending' },
  });
  const recoverGoal = vi.spyOn(book, 'recoverGoal').mockResolvedValue(true);
  const whenAlone = vi.fn(async (work: () => Promise<void>) => {
    if (options.alone === false) return false;
    await work();
    return true;
  });
  const approvals = createApprovalRegistry(book, {
    orphans: {
      agents: { others: () => options.others === true, whenAlone },
      runs: { owns: (goalId) => options.running === true && goalId === goal.id },
    },
  });
  return { book, goal, item, approvals, recoverGoal, whenAlone };
}

describe('an approval nothing here waits on', () => {
  it('is left to another agent that shares the state', async () => {
    const { book, item, approvals, recoverGoal, whenAlone } = await orphaned({ others: true });
    const answer = approvals.answer(item.id, true);
    await expect(answer).rejects.toBeInstanceOf(GoalRefusedError);
    await expect(answer).rejects.toThrow(
      'This approval is waiting in another agent; answer it there',
    );
    expect(whenAlone).not.toHaveBeenCalled();
    expect(recoverGoal).not.toHaveBeenCalled();
    expect((await book.feedItem(item.id))?.approval?.state).toBe('pending');
  });

  it('is left to another agent that started before this one could be alone', async () => {
    const { book, item, approvals, recoverGoal } = await orphaned({ alone: false });
    await expect(approvals.answer(item.id, true)).rejects.toThrow(
      'This approval is waiting in another agent; answer it there',
    );
    expect(recoverGoal).not.toHaveBeenCalled();
    expect((await book.feedItem(item.id))?.approval?.state).toBe('pending');
  });

  it('is still being prepared while its goal runs here', async () => {
    const { book, item, approvals, recoverGoal } = await orphaned({ running: true });
    const answer = approvals.answer(item.id, true);
    await expect(answer).rejects.toBeInstanceOf(GoalRefusedError);
    await expect(answer).rejects.toThrow('This approval is still being prepared; try again');
    expect(recoverGoal).not.toHaveBeenCalled();
    expect((await book.feedItem(item.id))?.approval?.state).toBe('pending');
  });

  it('puts its goal back to being due and expires it, never approving it', async () => {
    const { goal, item, approvals, recoverGoal, whenAlone } = await orphaned();
    expect((await approvals.answer(item.id, true)).approval?.state).toBe('expired');
    expect(whenAlone).toHaveBeenCalledTimes(1);
    expect(recoverGoal).toHaveBeenCalledWith(goal.id);
  });
});
