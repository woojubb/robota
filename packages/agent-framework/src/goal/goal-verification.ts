/**
 * Verifies a goal the agent reported satisfied: runs its checks and ties them to one source.
 *
 * A result counts only for the source it ran on, so the source is read before and after, and a check
 * that leaves it changed fails the verification even when it exited 0. Whatever is wrong with the
 * source is the agent's to put right, so it is a failed verification, not an error of the run.
 */

import type { IGoalCheckPort, IGoalSourceReading } from './goal-check-port.js';
import type {
  IGoalCheckResult,
  IGoalRequirements,
  IGoalSource,
  IGoalVerification,
} from '@robota-sdk/agent-interface/session';

/** Most characters kept of what a check printed: the end, where a failing command says why. */
export const GOAL_CHECK_OUTPUT_LIMIT = 4_000;
const LISTED_PATHS = 10;
const SHORT_ID_LENGTH = 12;
const MS_PER_SECOND = 1_000;

export interface IVerifyGoalInput {
  requirements: IGoalRequirements;
  iteration: number;
  startedFrom?: IGoalSource;
  /** The git settings the goal started with. */
  startedSettings?: Readonly<Record<string, string>>;
  signal: AbortSignal;
}

function listPaths(paths: readonly string[]): string {
  const more = paths.length - LISTED_PATHS;
  return paths.slice(0, LISTED_PATHS).join(', ') + (more > 0 ? ` and ${more} more` : '');
}

/** Why a goal that must commit its work cannot start here: what is uncommitted would end up in it. */
export function commitStartProblem(reading: IGoalSourceReading | undefined): string | undefined {
  if (reading === undefined)
    return 'A goal that commits its work needs a git repository with a commit.';
  if (reading.source.branch === undefined)
    return 'A goal that commits its work needs a branch checked out.';
  if (!reading.source.committed) {
    return `A goal that commits its work must start from a clean checkout; not committed: ${listPaths(reading.uncommitted)}.`;
  }
  return undefined;
}

async function commitProblem(
  port: IGoalCheckPort,
  reading: IGoalSourceReading | undefined,
  startedFrom: IGoalSource | undefined,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (reading === undefined) return 'The workspace has no commit to check.';
  const { source, uncommitted } = reading;
  if (source.branch !== startedFrom?.branch) {
    return `The goal started on branch ${startedFrom?.branch}, but the checkout is on ${source.branch ?? 'no branch'}. Commit the work on ${startedFrom?.branch}.`;
  }
  if (!source.committed) return `Not everything is committed: ${listPaths(uncommitted)}.`;
  if (
    startedFrom !== undefined &&
    (await port.isPartOf(source.commit, startedFrom.commit, signal))
  ) {
    return 'Nothing was committed since the goal started.';
  }
  return undefined;
}

function tail(output: string): string {
  const text = output.trimEnd();
  if (text.length <= GOAL_CHECK_OUTPUT_LIMIT) return text;
  // A cut inside a character would leave half of it, which is not valid text to send on.
  return `…${text.slice(-GOAL_CHECK_OUTPUT_LIMIT).replace(/^[\uDC00-\uDFFF]/, '')}`;
}

export async function verifyGoal(
  port: IGoalCheckPort,
  input: IVerifyGoalInput,
): Promise<IGoalVerification> {
  const { requirements, iteration, startedFrom, startedSettings, signal } = input;
  const checks: IGoalCheckResult[] = [];
  let reading: IGoalSourceReading | undefined;
  const verification = (passed: boolean, problem?: string): IGoalVerification => ({
    iteration,
    passed,
    ...(problem !== undefined ? { problem } : {}),
    ...(reading !== undefined ? { source: reading.source } : {}),
    checks,
  });
  try {
    reading = await port.readSource(signal, startedSettings);
    const problem = requirements.commit
      ? await commitProblem(port, reading, startedFrom, signal)
      : undefined;
    if (problem !== undefined) return verification(false, problem);
  } catch (error) {
    signal.throwIfAborted();
    return verification(false, error instanceof Error ? error.message : String(error));
  }

  for (const command of requirements.checks) {
    signal.throwIfAborted();
    const result = await port.runCheck(command, signal);
    signal.throwIfAborted();
    checks.push({ command, ...result, output: tail(result.output) });
    if (result.exitCode !== 0) return verification(false);
  }

  let after: IGoalSourceReading | undefined;
  try {
    after = await port.readSource(signal, startedSettings);
  } catch (error) {
    signal.throwIfAborted();
    return verification(false, error instanceof Error ? error.message : String(error));
  }
  const same =
    after?.source.commit === reading?.source.commit &&
    after?.source.tree === reading?.source.tree &&
    after?.source.branch === reading?.source.branch;
  return same
    ? verification(true)
    : verification(
        false,
        'The checks changed the working tree, so they did not check what is there now.',
      );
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
