/**
 * Verifies a goal the agent reported satisfied: runs its checks and ties them to one source.
 *
 * A result counts only for the source it ran on, so the source is read before and after, and a check
 * that leaves it changed fails the verification even when it exited 0.
 */

import type { IGoalCheckPort } from './goal-check-port.js';
import type {
  IGoalCheckResult,
  IGoalRequirements,
  IGoalSource,
  IGoalVerification,
} from '@robota-sdk/agent-interface/session';

/** Most characters kept of what a check printed: the end, where a failing command says why. */
export const GOAL_CHECK_OUTPUT_LIMIT = 4_000;
const SHORT_ID_LENGTH = 12;
const MS_PER_SECOND = 1_000;

export interface IVerifyGoalInput {
  requirements: IGoalRequirements;
  iteration: number;
  startedFrom?: IGoalSource;
  signal: AbortSignal;
}

function commitProblem(
  source: IGoalSource | undefined,
  startedFrom: IGoalSource | undefined,
): string | undefined {
  if (source === undefined) return 'The workspace has no commit to check.';
  if (!source.committed) return 'Some changes are not committed.';
  if (source.commit === startedFrom?.commit) return 'Nothing was committed since the goal started.';
  return undefined;
}

function tail(output: string): string {
  const text = output.trimEnd();
  return text.length <= GOAL_CHECK_OUTPUT_LIMIT ? text : `…${text.slice(-GOAL_CHECK_OUTPUT_LIMIT)}`;
}

export async function verifyGoal(
  port: IGoalCheckPort,
  input: IVerifyGoalInput,
): Promise<IGoalVerification> {
  const { requirements, iteration, signal } = input;
  const source = await port.readSource(signal);
  const verification = (
    passed: boolean,
    checks: IGoalCheckResult[],
    problem?: string,
  ): IGoalVerification => ({
    iteration,
    passed,
    ...(problem !== undefined ? { problem } : {}),
    ...(source !== undefined ? { source } : {}),
    checks,
  });

  const uncommitted = requirements.commit ? commitProblem(source, input.startedFrom) : undefined;
  if (uncommitted !== undefined) return verification(false, [], uncommitted);

  const checks: IGoalCheckResult[] = [];
  for (const command of requirements.checks) {
    signal.throwIfAborted();
    const result = await port.runCheck(command, signal);
    signal.throwIfAborted();
    checks.push({ command, ...result, output: tail(result.output) });
    if (result.exitCode !== 0) return verification(false, checks);
  }

  const after = await port.readSource(signal);
  if (after?.commit !== source?.commit || after?.tree !== source?.tree) {
    return verification(
      false,
      checks,
      'The checks changed the working tree, so they did not check what is there now.',
    );
  }
  return verification(true, checks);
}

/** One line per check, in the words every surface shows. */
export function formatGoalVerification(verification: IGoalVerification): string {
  const { source, checks, problem, passed } = verification;
  const where =
    source === undefined
      ? 'the workspace'
      : `commit ${source.commit.slice(0, SHORT_ID_LENGTH)}` +
        (source.committed
          ? ''
          : ` with uncommitted changes (tree ${source.tree.slice(0, SHORT_ID_LENGTH)})`);
  return [
    `Goal checks ${passed ? 'passed' : 'did not pass'} on ${where}.`,
    ...checks.map(
      ({ command, exitCode, durationMs }) =>
        `  ${exitCode === null ? 'did not finish' : `exit ${exitCode}`} (${(durationMs / MS_PER_SECOND).toFixed(1)}s): ${command}`,
    ),
    ...(problem !== undefined ? [`  ${problem}`] : []),
  ].join('\n');
}
