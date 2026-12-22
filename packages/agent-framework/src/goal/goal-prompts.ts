/**
 * Prompt composition for autonomous objective pursuit.
 *
 * These prompts inject the objective into each goal-driven turn and instruct the agent to use the
 * {@link GOAL_SIGNAL_TOOL_NAME} completion-signal tool. They are deliberately vendor-neutral.
 */

import { GOAL_SIGNAL_TOOL_NAME } from './goal-status-tool.js';

import type { IGoalRequirements, IGoalState } from '@robota-sdk/agent-interface/session';

const SIGNAL_INSTRUCTION =
  `When you have made as much progress as you can this turn, call \`${GOAL_SIGNAL_TOOL_NAME}\`: ` +
  `use status "satisfied" once the goal is fully achieved, or status "continue" with a short ` +
  `reason describing the remaining work. Do the actual work with your tools first; the signal ` +
  `only reports your assessment.`;

/** What must hold before the goal ends, told up front so the agent works to it. */
function describeRequirements(requirements: IGoalRequirements | undefined): string[] {
  if (requirements === undefined) return [];
  const { checks, commit } = requirements;
  return [
    ``,
    `A "satisfied" report is verified by the host, not taken as proof.` +
      (commit
        ? ` Commit the finished work first, on the branch that is checked out now and as this ` +
          `repository's rules say; only a committed source is verified, and publishing it is not your task.`
        : ``),
    ...(checks.length > 0
      ? [
          `The host then runs these commands in the workspace, and each must exit 0:`,
          ...checks.map((command) => `- ${command}`),
          `Run them yourself before you report. What fails comes back to you as the next iteration.`,
        ]
      : []),
  ];
}

/** Why the last "satisfied" report did not end the goal; empty unless that report is the latest. */
function describeFailedVerification(goal: IGoalState): string[] {
  const { verification } = goal;
  if (verification === undefined || verification.iteration !== goal.iterations) return [];
  const failed = verification.checks.find((check) => check.exitCode !== 0);
  return [
    ``,
    `You reported this goal satisfied, but the host's verification did not pass.`,
    ...(verification.problem !== undefined ? [verification.problem] : []),
    ...(failed !== undefined
      ? [
          failed.exitCode === null
            ? `This command did not finish: ${failed.command}`
            : `This command exited ${failed.exitCode}: ${failed.command}`,
          `The end of its output:`,
          failed.output,
        ]
      : []),
  ];
}

/** The prompt that kicks off goal pursuit (first iteration). */
export function buildGoalStartPrompt(goal: Pick<IGoalState, 'objective' | 'requirements'>): string {
  return [
    `You have been assigned an autonomous goal to pursue across multiple turns:`,
    ``,
    `GOAL: ${goal.objective}`,
    ...describeRequirements(goal.requirements),
    ``,
    `Work toward this goal now. ${SIGNAL_INSTRUCTION}`,
  ].join('\n');
}

/** The continuation prompt for each subsequent goal-driven turn. */
export function buildGoalContinuationPrompt(goal: IGoalState): string {
  const last = goal.progress[goal.progress.length - 1];
  const remaining = last?.reason ? `\nMost recent assessment: ${last.reason}` : '';
  return [
    `Continue pursuing the assigned goal (iteration ${goal.iterations + 1} of at most ${goal.maxIterations}).`,
    ``,
    `GOAL: ${goal.objective}${remaining}`,
    ...describeRequirements(goal.requirements),
    ...describeFailedVerification(goal),
    ``,
    `Keep going from where you left off. ${SIGNAL_INSTRUCTION}`,
  ].join('\n');
}
