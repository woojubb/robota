/**
 * What `settled()` waits for. A run kind can go on after its run has ended, and that work can start
 * another run, so whoever waits for the agent to have nothing left to do waits for it too; whoever waits
 * for one goal's run does not, since that work is itself among those who wait for the run.
 */
import { describe, expect, it, vi } from 'vitest';

import { createCaseRunKind } from '../../cases/run-kind.js';
import { CONNECTOR_ACTION_CALLS } from '../../connectors/tools.js';
import { createUnitActivity } from '../../base/unit/activity.js';
import { createMemoryGoalStore } from '../../testing/goals-memory-store.js';
import { createApprovalRegistry } from '../approvals.js';
import { GoalBook } from '../book.js';
import { createGoalRunner } from '../runner.js';
import { createRunList } from '../run-list.js';

import type { TRunSession } from '../run-list.js';
import type { IGoal } from '../types.js';

const session = (): TRunSession =>
  ({
    on: () => undefined,
    off: () => undefined,
    submit: async () => ({ turnId: 'turn', completed: Promise.resolve({ response: 'Done.' }) }),
    resolvePermission: () => undefined,
    abort: () => undefined,
    shutdown: async () => undefined,
  }) as unknown as TRunSession;

describe('waiting for the runs to settle', () => {
  it('covers the work a run kind keeps after its run, and the run that work starts', async () => {
    const goals = new GoalBook({ store: createMemoryGoalStore() });
    const goal = await goals.create({ title: 'Case', instructions: 'Continue.', caseId: 'case-1' });
    const outcomes = async () => (await goals.runs(goal.id)).map((run) => run.outcome);
    const runs = createRunList();
    let open!: () => void;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    const ended = vi
      .fn<(goal: IGoal, over: Promise<void>) => Promise<boolean>>()
      // After the first run the goal is due again, once the test lets the kept work go on.
      .mockImplementationOnce(async (_goal, over) => {
        await opened;
        await over;
        await goals.runAgain(goal.id);
        return true;
      })
      .mockResolvedValue(false);
    const runner = createGoalRunner({
      action: CONNECTOR_ACTION_CALLS,
      activity: createUnitActivity(),
      approvals: createApprovalRegistry(goals),
      book: goals,
      runs,
      openSession: session,
      kinds: [
        createCaseRunKind({
          turns: { shape: async () => undefined, quiet: async () => true, ended },
          answerPending: () => false,
          runs,
          keep: runs.keep,
        }),
      ],
    });

    expect(await runner.runDue()).toBe(1);
    const everything = runner.settled();
    // The goal's own run is over although its kept work is not. That work asks for the same thing, so it
    // would wait for itself if this covered it.
    await runner.settled(goal.id);
    expect(await outcomes()).toEqual(['done']);
    open();
    await everything;
    expect(await outcomes()).toEqual(['done', 'done']);
  });

  it('ends when kept work fails', async () => {
    const runs = createRunList();
    runs.keep(Promise.reject(new Error('the goals could not be read')));
    await expect(runs.settled()).resolves.toBeUndefined();
  });
});
