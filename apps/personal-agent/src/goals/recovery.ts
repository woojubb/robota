/**
 * Puts back what an agent that stopped left half way, before due goals are looked for: an answer that
 * was accepted and not yet queued, a turn on a case whose owner is gone, and goals still marked as
 * running. The agents that share a state folder each do this, so what another live agent still owns is
 * left to it, and what only one agent may decide is done only by one that is alone.
 */
import type { IApprovalRegistry } from './approvals.js';
import type { GoalBook } from './book.js';
import type { IGoalRunnerOptions } from './runner.js';

/** Which agents share this state folder, and which of them have stopped. */
export interface IRunOwners {
  readonly id: string;
  ownerExited(ownerId: string): boolean;
  stoppedOwners(): readonly string[];
  forgetStopped(ownerId: string): void;
  /** Does the work only when no other agent shares the state; says whether it did. */
  whenAlone(work: () => Promise<unknown>): Promise<boolean>;
}

/** The answers that were accepted and whose turn may not have been queued yet. */
export interface IPendingAnswers {
  recover(): Promise<unknown>;
  hasOwner(ownerId: string): boolean;
  /** Holds off every change to the answers and their cases while the work is done. */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
}

export interface IGoalRecoveryOptions {
  readonly goals: GoalBook;
  readonly approvals: Pick<IApprovalRegistry, 'restore'>;
  readonly owners: IRunOwners;
  readonly answers: IPendingAnswers;
}

export interface IGoalRecovery {
  readonly beforeRunDue: NonNullable<IGoalRunnerOptions['beforeRunDue']>;
  /** Drop the marks of stopped agents that nothing refers to any more. */
  forgetStoppedOwners(): Promise<void>;
}

export function createGoalRecovery(options: IGoalRecoveryOptions): IGoalRecovery {
  const { goals, approvals, owners, answers } = options;

  const forgetStoppedOwners = (): Promise<void> =>
    answers.exclusive(async () => {
      const stopped = owners.stoppedOwners();
      const referred = new Set(
        (await goals.list()).flatMap((goal) =>
          [goal.pendingCaseAnswer?.ownerId, goal.activeCaseRun?.ownerId].filter(
            (owner): owner is string => owner !== undefined,
          ),
        ),
      );
      for (const owner of stopped) {
        if (referred.has(owner) || answers.hasOwner(owner)) continue;
        try {
          owners.forgetStopped(owner);
        } catch {
          /* Leave it for a later cleanup. */
        }
      }
    });

  return {
    forgetStoppedOwners,
    beforeRunDue: async (isRunning, recover) => {
      await answers.recover();
      for (const goal of await goals.list()) {
        const runOwner = goal.activeCaseRun?.ownerId;
        if (
          runOwner !== undefined &&
          ((runOwner === owners.id && !isRunning(goal.id)) || owners.ownerExited(runOwner))
        ) {
          try {
            await goals.recoverCaseOwner(goal.id, runOwner, owners.id, goal.activeCaseRun!.runId);
          } catch {
            // Keep this run closed while other goals continue.
          }
        }
        const owner = goal.pendingCaseAnswer?.ownerId;
        if (owner !== undefined && owners.ownerExited(owner))
          await goals.adoptCaseAnswer(goal.id, owner, owners.id);
      }
      await owners.whenAlone(async () => {
        await approvals.restore();
        for (const goal of await goals.list()) {
          if (isRunning(goal.id)) continue;
          if (goal.activeCaseRun !== undefined) {
            try {
              await recover(goal.id, () =>
                goals.recoverCaseOwner(
                  goal.id,
                  goal.activeCaseRun!.ownerId,
                  owners.id,
                  goal.activeCaseRun!.runId,
                ),
              );
            } catch {
              // An unreadable run stays closed while other goals continue.
            }
            continue;
          }
          await recover(goal.id, () => goals.recoverGoal(goal.id, { adoptOwner: owners.id }));
        }
      });
      await forgetStoppedOwners().catch(() => undefined);
    },
  };
}
