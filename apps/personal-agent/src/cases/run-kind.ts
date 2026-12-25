/** The runs of the goals that give the agent its turn on a case. */
import type { TRuns } from '../goals/run-list.js';
import type { IRunKind } from '../goals/runner.js';
import type { ICaseTurns } from './turns.js';

export interface ICaseRunKindOptions {
  readonly turns: Pick<ICaseTurns, 'shape' | 'quiet' | 'ended'>;
  /** Whether an accepted answer is still waiting to be recorded, so its turn must not start yet. */
  readonly answerPending: (feedItemId: string, caseId: string) => boolean;
  readonly runs: Pick<TRuns, 'settled' | 'wake'>;
  /** Work that goes on after the run has ended is kept, so a shutdown waits for it. */
  readonly keep: (work: Promise<unknown>) => void;
}

export function createCaseRunKind(options: ICaseRunKindOptions): IRunKind {
  const { turns, answerPending, runs, keep } = options;
  return {
    owns: (goal) => goal.caseId !== undefined,
    mayStart: (goal) => {
      if (goal.activeCaseRun !== undefined) return false;
      const answerId = goal.pendingCaseAnswer?.feedItemId ?? goal.lastCaseAnswerId;
      return goal.caseId === undefined || answerId === undefined
        ? true
        : !answerPending(answerId, goal.caseId);
    },
    shape: (goal, run) => turns.shape(goal, run),
    // A case turn that left a note, a question or its closing on the case has told the person already.
    quiet: (goal) => turns.quiet(goal),
    // An answer that came before the run was over started nothing: give it its turn now that it is.
    ended: (goal) =>
      keep(
        turns
          .ended(goal, runs.settled(goal.id))
          .then((again) => (again ? runs.wake() : undefined))
          .catch(() => undefined),
      ),
  };
}
