/** What the CLI asks of a headless goal run, from its flags, and what it does once the run ended. */
import { runtimeVersion } from '../startup/version.js';
import { continueGoalArgv } from '../utils/cli-args.js';
import {
  confirmPullRequestTarget,
  createPublishTools,
  publishGoalPullRequest,
  resolvePullRequestTarget,
} from './goal-pull-request.js';
import {
  collectGoalRunEvidence,
  formatRunUsage,
  formatVerifiedSource,
  renderGoalEvidence,
} from './goal-run-evidence.js';

import type {
  IHeadlessGoalAddition,
  IHeadlessGoalOptions,
  IHeadlessGoalRun,
} from '@robota-sdk/agent-framework';
import type { IGoalState } from '@robota-sdk/agent-interface/session';
import type { ICliRuntimeContext } from '../product/runtime-context.js';
import type { IParsedCliArgs } from '../utils/cli-args.js';
import type { IPublishTools, IPullRequestTarget } from './goal-pull-request.js';
import type { IGoalRunEvidence } from './goal-run-evidence.js';

export interface IGoalRunSetting {
  readonly productRuntime: ICliRuntimeContext;
  readonly cwd: string;
  readonly args: Pick<
    IParsedCliArgs,
    'goalMaxIterations' | 'goalChecks' | 'goalPr' | 'noSessionPersistence'
  >;
  /** This run's own options, which a continued run repeats. */
  readonly argv: readonly string[];
  readonly permissionMode: string;
  readonly restricted: boolean;
  readonly signal: AbortSignal;
  /** Injected by tests; the user's own `git` and `gh` otherwise. */
  readonly publishTools?: IPublishTools;
}

/**
 * The options of a goal run. Refuses, before anything is spent, a run whose result could never be
 * published: `resumed` is the goal `--goal-continue` goes on with.
 */
export async function goalRunOptions(
  setting: IGoalRunSetting,
  resumed?: IGoalState,
): Promise<IHeadlessGoalOptions> {
  const { goalMaxIterations, goalChecks, goalPr } = setting.args;
  let target: IPullRequestTarget | undefined;
  if (goalPr !== undefined) {
    if (resumed !== undefined && resumed.requirements?.commit !== true) {
      throw new Error(
        'This goal was not told to commit its work, so it has nothing to publish. ' +
          'Resume the session with --goal, --goal-check and --goal-pr instead.',
      );
    }
    target = await resolvePullRequestTarget(
      publishTools(setting),
      setting.cwd,
      goalPr,
      setting.signal,
    );
  }
  const startedAt = Date.now();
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
    onEnded: (run) => finishGoalRun(run, setting, startedAt, target),
  };
}

function publishTools({ publishTools: injected, productRuntime }: IGoalRunSetting): IPublishTools {
  return injected ?? createPublishTools(productRuntime.environment);
}

const quoted = (argument: string): string =>
  /^[\w@%+=:,./-]+$/.test(argument) ? argument : `'${argument.replaceAll("'", `'\\''`)}'`;

async function finishGoalRun(
  run: IHeadlessGoalRun,
  setting: IGoalRunSetting,
  startedAt: number,
  target: IPullRequestTarget | undefined,
): Promise<IHeadlessGoalAddition> {
  const { productRuntime, args, argv, permissionMode, restricted } = setting;
  const { goal, sessionId } = run;
  const endedBefore = Date.parse(goal.endedAt ?? '') < startedAt;
  const evidence = collectGoalRunEvidence(run, {
    agent: `${productRuntime.vocabulary.cliName} ${runtimeVersion(productRuntime)}`,
    ...(endedBefore
      ? {}
      : { setting: { permissionMode, workspace: restricted ? 'restricted' : 'trusted' } }),
  });
  const usage = formatRunUsage(evidence);
  const repeat = args.noSessionPersistence
    ? undefined
    : [productRuntime.vocabulary.cliName, ...continueGoalArgv(argv, sessionId)]
        .map(quoted)
        .join(' ');
  const answer = (text: string, data: Readonly<Record<string, unknown>> = {}) => ({
    data: { run: evidence, ...data },
    text: `${usage}${text}`,
  });

  if (goal.status === 'active') {
    return repeat === undefined
      ? answer('\nThe work so far is kept in the working tree; its session was not saved.')
      : answer(`\nThe work so far is kept. Go on with: ${repeat}`, { continueWith: repeat });
  }
  if (goal.status !== 'satisfied') {
    const next = args.noSessionPersistence
      ? ''
      : ` To go on, resume the session with a new one and the same flags: --resume ${sessionId} --goal <objective>`;
    return answer(`\nThe work so far is kept, but this goal is over.${next}`);
  }
  const { commit, branch } = goal.verification?.source ?? {};
  if (target === undefined) {
    return goal.requirements?.commit === true
      ? answer(`\nCommit ${commit} on ${branch} is not published; --goal-pr <base> publishes it.`)
      : answer('');
  }

  try {
    const pullRequest = await publish(run, setting, target, evidence);
    const done = pullRequest.opened ? 'opened' : 'updated';
    return answer(`\nPull request ${done}: ${pullRequest.url}`, { pullRequest });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      failed: true,
      ...answer(
        `\nCommit ${commit} on ${branch} is verified, but no pull request carries it: ${reason}` +
          (repeat === undefined ? '' : `\nRepeat only that step with: ${repeat}`),
        {
          pullRequestError: reason,
          ...(repeat === undefined ? {} : { continueWith: repeat }),
        },
      ),
    };
  }
}

async function publish(
  run: IHeadlessGoalRun,
  setting: IGoalRunSetting,
  target: IPullRequestTarget,
  evidence: IGoalRunEvidence,
): Promise<Awaited<ReturnType<typeof publishGoalPullRequest>>> {
  const { cwd, signal } = setting;
  const { verification, startedFrom } = run.goal;
  const body = renderGoalEvidence(run, evidence);
  const tools = publishTools(setting);
  const source = verification?.source;
  if (source === undefined || target.branch !== source.branch) {
    throw new Error(
      `${target.branch} is checked out, but the work was verified on ${source?.branch}.`,
    );
  }
  await confirmPullRequestTarget(tools, cwd, target, signal);
  return publishGoalPullRequest(tools, {
    cwd,
    target,
    commit: source.commit,
    ...(startedFrom !== undefined ? { startCommit: startedFrom.commit } : {}),
    body,
    sourceLine: formatVerifiedSource(run.goal),
    signal,
  });
}
