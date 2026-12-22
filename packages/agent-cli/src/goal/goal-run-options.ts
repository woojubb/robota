/** What the CLI asks of a headless goal run, from its flags, and what it does once the run ended. */
import { runtimeVersion } from '../startup/version.js';
import { collectGoalRunEvidence, formatRunUsage, renderGoalEvidence } from './goal-run-evidence.js';
import { createPublishTools, publishGoalPullRequest } from './goal-pull-request.js';

import type {
  IHeadlessGoalAddition,
  IHeadlessGoalOptions,
  IHeadlessGoalRun,
} from '@robota-sdk/agent-framework';
import type { ICliRuntimeContext } from '../product/runtime-context.js';
import type { IParsedCliArgs } from '../utils/cli-args.js';
import type { IPublishTools } from './goal-pull-request.js';

export interface IGoalRunSetting {
  readonly productRuntime: ICliRuntimeContext;
  readonly cwd: string;
  readonly args: Pick<
    IParsedCliArgs,
    'goalMaxIterations' | 'goalChecks' | 'goalPr' | 'noSessionPersistence'
  >;
  readonly permissionMode: string;
  readonly restricted: boolean;
  readonly signal: AbortSignal;
  /** Injected by tests; the user's own `git` and `gh` otherwise. */
  readonly publishTools?: IPublishTools;
}

export function goalRunOptions(setting: IGoalRunSetting): IHeadlessGoalOptions {
  const { goalMaxIterations, goalChecks, goalPr } = setting.args;
  return {
    ...(goalMaxIterations !== undefined ? { maxIterations: goalMaxIterations } : {}),
    ...(goalChecks !== undefined
      ? {
          requirements: {
            checks: [...goalChecks],
            ...(goalPr !== undefined ? { commit: true as const } : {}),
          },
        }
      : {}),
    signal: setting.signal,
    onEnded: (run) => finishGoalRun(run, setting),
  };
}

async function finishGoalRun(
  run: IHeadlessGoalRun,
  { productRuntime, cwd, args, permissionMode, restricted, publishTools }: IGoalRunSetting,
): Promise<IHeadlessGoalAddition> {
  const { goal, sessionId } = run;
  const evidence = collectGoalRunEvidence(run, {
    agent: `${productRuntime.vocabulary.cliName} ${runtimeVersion(productRuntime)}`,
    permissionMode,
    workspace: restricted ? 'restricted' : 'trusted',
  });
  const usage = formatRunUsage(evidence);
  if (goal.status === 'active' && !args.noSessionPersistence) {
    const command = `${productRuntime.vocabulary.resumeCommand(sessionId)} --goal-continue`;
    return {
      data: { run: evidence, continueWith: command },
      text: `${usage}\nThe work so far is kept. Continue it with: ${command}`,
    };
  }
  if (goal.status !== 'satisfied' || args.goalPr === undefined) {
    return { data: { run: evidence }, text: usage };
  }

  try {
    const { verification, startedFrom } = goal;
    const body = renderGoalEvidence(run, evidence);
    const pullRequest = await publishGoalPullRequest(
      publishTools ?? createPublishTools(productRuntime.environment),
      {
        cwd,
        base: args.goalPr,
        commit: verification?.source?.commit ?? '',
        ...(startedFrom !== undefined ? { startCommit: startedFrom.commit } : {}),
        body,
      },
    );
    return {
      data: { run: evidence, pullRequest },
      text: `${usage}\nPull request ${pullRequest.opened ? 'opened' : 'updated'}: ${pullRequest.url}`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const retry = `${productRuntime.vocabulary.resumeCommand(sessionId)} --goal-continue --goal-pr ${args.goalPr}`;
    return {
      failed: true,
      data: { run: evidence, pullRequestError: message, continueWith: retry },
      text:
        `${usage}\nThe work is verified and committed, but no pull request carries it: ${message}\n` +
        `Try only that step again with: ${retry}`,
    };
  }
}
