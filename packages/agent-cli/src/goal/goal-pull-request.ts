/**
 * Publishes a verified commit as a pull request, through the user's own `git` and `gh`.
 *
 * The host does this and not the agent: what is pushed is exactly the commit the checks ran on, to a
 * branch the person chose, and the evidence beside it was not written by whoever made the change.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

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

const HEAD_POLL_ATTEMPTS = 10;
const HEAD_POLL_MS = 1_000;

export interface IPublishTools {
  /** Reads the repository, whose configuration the agent could have changed, without a token. */
  readonly git: IGitProcessPort;
  /** `git` with the GitHub token variables, for the one push. */
  readonly push: IGitProcessPort;
  readonly gh: IGitProcessPort;
  /** Between two looks at a pull request GitHub has not caught up with yet. */
  readonly wait: (signal: AbortSignal) => Promise<void>;
}

/** Where a verified commit goes. */
export interface IPullRequestTarget {
  /** `owner/name` of the repository the pull request is opened in. */
  readonly repository: string;
  readonly base: string;
  readonly branch: string;
  readonly remote: string;
  /** Every address a push to `remote` goes to. They may carry a credential, so they are never shown. */
  readonly pushUrls: string;
  /** Who owns the repository `remote` pushes to: another one than `repository`'s for a fork. */
  readonly headOwner: string;
}

export interface IGoalPullRequest {
  readonly url: string;
  readonly branch: string;
  readonly commit: string;
  /** False when the branch already had an open pull request: the evidence was added to it. */
  readonly opened: boolean;
}

export function createPublishTools(environment: TConfigEnvironment): IPublishTools {
  // Nobody is there to answer a sign-in prompt.
  const plain: NodeJS.ProcessEnv = {
    ...commandEnvironment(environment),
    GIT_TERMINAL_PROMPT: '0',
  };
  const signedIn: NodeJS.ProcessEnv = { ...plain, GH_PROMPT_DISABLED: '1' };
  for (const name of GITHUB_TOKEN_VARIABLES) {
    delete plain[name];
    if (environment[name] !== undefined) signedIn[name] = environment[name];
  }
  const git = createGitProcess({ env: plain });
  return {
    // What git looks up can be missing and fetched, which runs hooks the agent could have written.
    git: { run: (args, options) => git.run(['-c', 'core.hooksPath=/dev/null', ...args], options) },
    push: createGitProcess({ env: signedIn }),
    gh: createGitProcess({ executable: 'gh', env: signedIn }),
    wait: (signal) => delay(HEAD_POLL_MS, undefined, { signal }),
  };
}

type TRead = (tool: 'git' | 'push' | 'gh', ...args: string[]) => Promise<string>;

function reader(tools: IPublishTools, cwd: string, signal: AbortSignal): TRead {
  return async (tool, ...args) => {
    signal.throwIfAborted();
    const outcome = await tools[tool].run(args, { cwd, signal });
    const name = tool === 'gh' ? 'gh' : 'git';
    const verb = args.find((arg, index) => !arg.startsWith('-') && args[index - 1] !== '-c');
    if (outcome.kind === 'failed') throw new Error(`${name} ${verb} failed: ${outcome.detail}`);
    if (outcome.exitCode !== 0) {
      const said = outcome.stderr.trim() || outcome.stdout.trim();
      throw new Error(`${name} ${verb} failed (exit ${outcome.exitCode}): ${said}`);
    }
    return outcome.stdout.trim();
  };
}

/** The first value git has for one of `keys`; none is an answer too. */
async function configured(
  { git }: IPublishTools,
  cwd: string,
  signal: AbortSignal,
  keys: readonly string[],
): Promise<string | undefined> {
  for (const key of keys) {
    const outcome = await git.run(['config', '--get', key], { cwd, signal });
    const value = outcome.kind === 'exited' ? outcome.stdout.trim() : '';
    if (value !== '' && value !== '.') return value;
  }
  return undefined;
}

const urlPath = (name: string): string => name.split('/').map(encodeURIComponent).join('/');

/**
 * Works out where the checked-out branch is published, and refuses what would not be a pull request:
 * no branch, a base that does not exist, or a branch others build on. Asked before the goal starts, so
 * a run that could never be published does not spend a turn.
 */
export async function resolvePullRequestTarget(
  tools: IPublishTools,
  cwd: string,
  requestedBase: string,
  signal: AbortSignal,
): Promise<IPullRequestTarget> {
  const read = reader(tools, cwd, signal);
  const base = requestedBase.trim();
  const branch = await read('git', 'branch', '--show-current');
  if (branch === '') {
    throw new Error('No branch is checked out, so there is nothing to open a pull request from.');
  }
  const { nameWithOwner: repository, defaultBranchRef } = JSON.parse(
    await read('gh', 'repo', 'view', '--json', 'nameWithOwner,defaultBranchRef'),
  ) as { nameWithOwner: string; defaultBranchRef: { name: string } | null };
  if (branch === base || branch === defaultBranchRef?.name) {
    throw new Error(`${branch} is checked out; a pull request needs a branch of its own.`);
  }
  try {
    await read('gh', 'api', `repos/${repository}/git/ref/heads/${urlPath(base)}`);
  } catch (error) {
    signal.throwIfAborted();
    const said = error instanceof Error ? error.message : String(error);
    throw new Error(`${repository} has no branch ${base} to open a pull request into (${said}).`);
  }
  // In the order git itself chooses where to push.
  const remote =
    (await configured(tools, cwd, signal, [
      `branch.${branch}.pushRemote`,
      'remote.pushDefault',
      `branch.${branch}.remote`,
    ])) ?? 'origin';
  const pushUrls = await read('git', 'remote', 'get-url', '--push', '--all', remote);
  const [baseOwner = ''] = repository.split('/');
  const [, headOwner = baseOwner, name] =
    /[/:]([^/:]+)\/([^/]+?)(?:\.git)?\/?$/.exec(pushUrls.split('\n')[0] ?? '') ?? [];
  const pushedTo = sameName(headOwner, baseOwner) ? repository : `${headOwner}/${name}`;
  if (await isProtected(read, pushedTo, branch)) {
    throw new Error(
      `${branch} is a protected branch of ${pushedTo}; a pull request needs a branch of its own.`,
    );
  }
  return { repository, base, branch, remote, pushUrls, headOwner };
}

const sameName = (one: string, other: string): boolean => one.toLowerCase() === other.toLowerCase();

/** A branch that is not published yet is not protected either. */
async function isProtected(read: TRead, repository: string, branch: string): Promise<boolean> {
  try {
    const path = `repos/${repository}/branches/${urlPath(branch)}`;
    return (await read('gh', 'api', path, '--jq', '.protected')) === 'true';
  } catch (error) {
    if (error instanceof Error && error.message.includes('HTTP 404')) return false;
    throw error;
  }
}

/**
 * The target again, as the goal leaves it. The agent can change the repository's settings, so one that
 * no longer leads where it did when the person started the run is refused.
 */
export async function confirmPullRequestTarget(
  tools: IPublishTools,
  cwd: string,
  target: IPullRequestTarget,
  signal: AbortSignal,
): Promise<void> {
  const now = await resolvePullRequestTarget(tools, cwd, target.base, signal);
  const changed = (Object.keys(target) as (keyof IPullRequestTarget)[]).filter(
    (key) => now[key] !== target[key],
  );
  if (changed.length > 0) {
    throw new Error(
      `Where this branch is published changed while the goal ran (${changed.join(', ')}). ` +
        'Check the repository settings before you repeat this step.',
    );
  }
}

export interface IPublishInput {
  readonly cwd: string;
  readonly target: IPullRequestTarget;
  readonly startCommit?: string;
  readonly commit: string;
  readonly body: string;
  /** The line of `body` that names the verified source: a pull request that has it is told nothing. */
  readonly sourceLine: string;
  readonly signal: AbortSignal;
}

export async function publishGoalPullRequest(
  tools: IPublishTools,
  { cwd, target, commit, startCommit, body, sourceLine, signal }: IPublishInput,
): Promise<IGoalPullRequest> {
  const read = reader(tools, cwd, signal);
  const { repository, base, branch, remote, headOwner } = target;
  if ((await read('git', 'rev-parse', '--verify', `refs/heads/${branch}^{commit}`)) !== commit) {
    throw new Error(`${branch} is no longer at the verified commit ${commit}.`);
  }
  const title = await titleOf(read, commit, startCommit);

  // The repository's hooks are files the agent could have changed, and this one call holds the
  // token; the checks have run, and the repository's own gates judge the pull request. Settings that
  // push tags or submodules along are overruled: nobody verified those.
  await read(
    'push',
    '-c',
    'core.hooksPath=/dev/null',
    'push',
    '--no-follow-tags',
    '--recurse-submodules=no',
    remote,
    `${commit}:refs/heads/${branch}`,
  );

  const directory = await mkdtemp(join(tmpdir(), 'goal-pull-request-'));
  const bodyFile = join(directory, 'body.md');
  try {
    await writeFile(bodyFile, body, 'utf8');
    const existing = await openPullRequest(read, target);
    if (existing === undefined) {
      const sameOwner = sameName(headOwner, repository.split('/')[0] ?? '');
      const created = await read(
        'gh',
        ...['pr', 'create', '--repo', repository, '--base', base],
        ...['--head', sameOwner ? branch : `${headOwner}:${branch}`],
        ...['--title', title, '--body-file', bodyFile],
      );
      const url = created.split('\n').at(-1) ?? '';
      await untilAtCommit(tools, read, url, commit, signal);
      return { url, branch, commit, opened: true };
    }
    const said = await untilAtCommit(tools, read, existing, commit, signal);
    // A step repeated after it had already spoken does not speak twice.
    if (!said.some((text) => text.includes(sourceLine))) {
      await read('gh', 'pr', 'comment', existing, '--body-file', bodyFile);
    }
    return { url: existing, branch, commit, opened: false };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** The subject of the first commit of the work, not of one the work was put on top of meanwhile. */
async function titleOf(read: TRead, commit: string, startCommit?: string): Promise<string> {
  const log = ['log', '--no-show-signature', '--no-merges', '--format=%s'];
  const known = [...(startCommit === undefined ? [] : [startCommit]), '--remotes'];
  const subjects = await read('git', ...log, '--reverse', commit, '--not', ...known);
  const [first] = subjects.split('\n').filter(Boolean);
  return first ?? (await read('git', ...log, '-1', commit));
}

/** The branch's own open pull request: another fork's branch may have the same name. */
async function openPullRequest(
  read: TRead,
  { repository, base, branch, headOwner }: IPullRequestTarget,
): Promise<string | undefined> {
  const found = JSON.parse(
    await read(
      'gh',
      ...['pr', 'list', '--repo', repository, '--base', base, '--head', branch],
      ...['--state', 'open', '--json', 'url,headRepositoryOwner'],
    ),
  ) as { url: string; headRepositoryOwner: { login: string } | null }[];
  return found.find((one) => sameName(one.headRepositoryOwner?.login ?? '', headOwner))?.url;
}

/** Waits until GitHub shows the pull request at the verified commit, and gives all it says. */
async function untilAtCommit(
  tools: IPublishTools,
  read: TRead,
  url: string,
  commit: string,
  signal: AbortSignal,
): Promise<readonly string[]> {
  let head = '';
  for (let attempt = 0; attempt < HEAD_POLL_ATTEMPTS; attempt++) {
    if (attempt > 0) await tools.wait(signal);
    const seen = JSON.parse(
      await read('gh', 'pr', 'view', url, '--json', 'headRefOid,body,comments'),
    ) as { headRefOid: string; body: string; comments: { body: string }[] };
    if (seen.headRefOid === commit) return [seen.body, ...seen.comments.map(({ body }) => body)];
    head = seen.headRefOid;
  }
  throw new Error(`${url} is at ${head}, not at the verified commit ${commit}.`);
}
