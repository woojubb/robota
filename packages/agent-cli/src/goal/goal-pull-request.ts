/**
 * Publishes a verified commit as a pull request, through the user's own `git` and `gh`.
 *
 * The host does this and not the agent: what is pushed is exactly the commit the checks ran on, and
 * the evidence beside it was not written by whoever made the change.
 */
import { createGitProcess } from '@robota-sdk/agent-framework/node';

import { commandEnvironment } from '../product/command-environment.js';

import type { IGitProcessPort } from '@robota-sdk/agent-framework';
import type { TConfigEnvironment } from '@robota-sdk/product-config';

/** What signs `gh` in; the agent's commands run without them when the host publishes. */
export const GITHUB_TOKEN_VARIABLES = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
] as const;

export interface IGoalPullRequestInput {
  readonly cwd: string;
  /** The branch the pull request is to be merged into. */
  readonly base: string;
  readonly startCommit?: string;
  readonly commit: string;
  readonly body: string;
}

export interface IGoalPullRequest {
  readonly url: string;
  readonly branch: string;
  readonly commit: string;
  /** False when the branch already had an open pull request: the evidence was added to it. */
  readonly opened: boolean;
}

export interface IPublishTools {
  readonly git: IGitProcessPort;
  readonly gh: IGitProcessPort;
}

export function createPublishTools(environment: TConfigEnvironment): IPublishTools {
  const env: NodeJS.ProcessEnv = { ...commandEnvironment(environment), GH_PROMPT_DISABLED: '1' };
  for (const name of GITHUB_TOKEN_VARIABLES) {
    if (environment[name] !== undefined) env[name] = environment[name];
  }
  return { git: createGitProcess({ env }), gh: createGitProcess({ executable: 'gh', env }) };
}

export async function publishGoalPullRequest(
  { git, gh }: IPublishTools,
  input: IGoalPullRequestInput,
): Promise<IGoalPullRequest> {
  const { cwd, base, commit, startCommit, body } = input;
  const read = async (
    tool: IGitProcessPort,
    name: string,
    args: readonly string[],
  ): Promise<string> => {
    const outcome = await tool.run(args, { cwd });
    if (outcome.kind === 'failed') throw new Error(`${name} ${args[0]} failed: ${outcome.detail}`);
    if (outcome.exitCode !== 0) {
      const said = outcome.stderr.trim() || outcome.stdout.trim();
      throw new Error(`${name} ${args[0]} failed (exit ${outcome.exitCode}): ${said}`);
    }
    return outcome.stdout.trim();
  };

  const branch = await read(git, 'git', ['branch', '--show-current']);
  if (branch === '')
    throw new Error('The work is on no branch, so there is nothing to open a pull request from.');
  if (branch === base)
    throw new Error(`The work is on ${base} itself; a pull request needs a branch of its own.`);
  if ((await read(git, 'git', ['rev-parse', 'HEAD'])) !== commit) {
    throw new Error(`${branch} is no longer at the verified commit ${commit}.`);
  }
  const configured = await git.run(['config', `branch.${branch}.remote`], { cwd });
  const tracked = configured.kind === 'exited' ? configured.stdout.trim() : '';
  const remote = tracked === '' || tracked === '.' ? 'origin' : tracked;

  // The repository's push hook is a file the agent could have changed, and this process holds the
  // token; the checks have run, and the repository's own gates judge the pull request.
  await read(git, 'git', ['push', '--no-verify', remote, `${commit}:refs/heads/${branch}`]);

  const [existing] = JSON.parse(
    await read(gh, 'gh', [
      'pr',
      'list',
      '--head',
      branch,
      '--base',
      base,
      '--state',
      'open',
      '--json',
      'url',
    ]),
  ) as { url: string }[];
  let url = existing?.url;
  if (url !== undefined) {
    await read(gh, 'gh', ['pr', 'comment', url, '--body', body]);
  } else {
    const range = startCommit === undefined ? ['-1', commit] : [`${startCommit}..${commit}`];
    const subjects = await read(git, 'git', ['log', '--reverse', '--format=%s', ...range]);
    const title = subjects.split('\n')[0] ?? branch;
    const created = await read(gh, 'gh', [
      'pr',
      'create',
      '--base',
      base,
      '--head',
      branch,
      '--title',
      title,
      '--body',
      body,
    ]);
    url = created.split('\n').at(-1) ?? '';
  }
  const { headRefOid } = JSON.parse(
    await read(gh, 'gh', ['pr', 'view', url, '--json', 'headRefOid']),
  ) as { headRefOid: string };
  if (headRefOid !== commit) {
    throw new Error(`${url} is at ${headRefOid}, not at the verified commit ${commit}.`);
  }
  return { url, branch, commit, opened: existing === undefined };
}
