/**
 * How the turn on a case is started, run and reported: when the person answers a case's question the
 * agent takes one more turn on that case, as a goal of its own, to decide what the answer means. The
 * goal machinery is the ordinary one; this is the part that knows about cases. The answer path queues
 * the turn; the owner can also authorize a specific connector for a turn, subject to a separate
 * approval for each action.
 */
import { caseTurnInstructions, caseTurnTools } from './turn-prompt.js';
import { CONNECTOR_TOOL_NAMES } from '../connectors/tools.js';
import { createCaseTools } from './tools.js';

import type { CaseBook } from './book.js';
import type { GoalBook } from '../goals/book.js';
import type { IGoal, IGoalRun } from '../goals/types.js';
import type { IGoalShape } from '../goals/runner.js';
import type { ICaseAction } from '../goals/runner.js';
import type { ICaseActionSnapshot } from './action.js';
import type { IOfferProposals } from '../tasks/proposals.js';
import type { ICaseAnswerSnapshots } from './answering.js';

export interface ICaseTurns {
  shape(goal: IGoal, run?: IGoalRun): Promise<IGoalShape | undefined>;
  quiet(goal: IGoal): Promise<boolean>;
  /**
   * Called when a case turn has ended, whether it went well or not; its goal counts as running until
   * `over`. An answer that comes before then is queued by its owner but starts nothing. This says, once
   * the run is over, whether such an answer waits, so the host can look for due goals again.
   */
  ended(goal: IGoal, over: Promise<void>): Promise<boolean>;
}

export function createCaseTurns(options: {
  readonly goals: GoalBook;
  readonly cases: CaseBook;
  /** The offers a turn may propose: its own tool with the turn's bounds. */
  readonly offers?: Pick<IOfferProposals, 'runTools'>;
  /** The authority kept for each accepted answer, which only the turn on that answer uses. */
  readonly snapshots: Pick<ICaseAnswerSnapshots, 'take'>;
  readonly makeAction?: (snapshot: ICaseActionSnapshot) => ICaseAction;
}): ICaseTurns {
  /** How many events a case had when its turn began, to tell what the turn left and what came during it. */
  const atStart = new Map<string, number>();

  return {
    async shape(goal, run) {
      if (goal.caseId === undefined) return undefined;
      // Read when the turn begins, not when the answer came: the case may have moved on since.
      const found = await options.cases.get(goal.caseId);
      if (found !== undefined) atStart.set(goal.id, found.history.length);
      const answerId = run?.caseAnswerId ?? found?.lastAnsweredFeedItemId;
      const kept = answerId === undefined ? undefined : options.snapshots.take(answerId);
      const snapshot = answerId === found?.lastAnsweredFeedItemId ? kept : undefined;
      if (found === undefined || found.state === 'closed') {
        return {
          instructions:
            'The case is gone or already settled. Say so in one line and do nothing else.',
          onlyTools: [],
        };
      }
      if (run?.caseAnswerId !== undefined && run.caseAnswerId !== found.lastAnsweredFeedItemId) {
        return {
          instructions: 'A newer answer is waiting for its own turn. Leave the case unchanged.',
          onlyTools: [],
        };
      }
      if (found.question !== undefined) {
        return {
          instructions:
            "The case is still waiting for the person's answer. Say so in one line and do nothing else.",
          onlyTools: [],
        };
      }
      if (answerId === undefined) {
        return {
          instructions: 'The answer cannot be identified. Leave the case unchanged.',
          onlyTools: [],
        };
      }
      const caseTools = createCaseTools(options.cases, { caseId: found.id, answerId });
      const offerTools =
        options.offers === undefined ? {} : { scopedTools: options.offers.runTools() };
      if (snapshot !== undefined && options.makeAction !== undefined) {
        return {
          instructions: caseTurnInstructions(found, { allowApprovedActions: true }),
          onlyTools: [...caseTurnTools(), CONNECTOR_TOOL_NAMES.act],
          caseAction: options.makeAction(snapshot),
          caseTools,
          ...offerTools,
        };
      }
      return {
        instructions: caseTurnInstructions(found),
        onlyTools: caseTurnTools(),
        caseTools,
        ...offerTools,
      };
    },

    /**
     * A turn that went well is quiet when it left a trace on the case: a note, a new question or the
     * closing is in the case and the feed already. The person's answer is not the turn's doing. A turn
     * that left none is reported, so a turn that did nothing is never silent. The runner asks only about a
     * run that ended well, so a failed one is always reported.
     */
    async quiet(goal) {
      if (goal.caseId === undefined) return false;
      const start = atStart.get(goal.id);
      if (start === undefined) return false;
      const found = await options.cases.get(goal.caseId);
      return found?.history.slice(start).some((event) => event.kind !== 'answered') === true;
    },

    async ended(goal, over) {
      if (goal.caseId === undefined) return false;
      // Forgotten at once: when the run is over the goal's next turn may already have begun.
      const start = atStart.get(goal.id);
      atStart.delete(goal.id);
      if (start === undefined) return false;
      await over;
      return (await options.goals.get(goal.id))?.pendingCaseAnswer !== undefined;
    },
  };
}
