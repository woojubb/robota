import { describe, expect, it, vi } from 'vitest';

import {
  confirmPullRequestTarget,
  createPublishTools,
  publishGoalPullRequest,
  resolvePullRequestTarget,
} from '../goal-pull-request.js';

import type { IGitProcessPort } from '@robota-sdk/agent-framework';
import type { IPublishTools, IPullRequestTarget } from '../goal-pull-request.js';

type TAnswer = string | { exitCode: number; stderr: string };
type TAnswers = Record<string, TAnswer | TAnswer[]>;

/** Answers by the longest matching prefix of the joined arguments; a list answers in order. */
function tool(answers: TAnswers): IGitProcessPort & { calls: string[] } {
  const calls: string[] = [];
  const used = new Map<string, number>();
  return {
    calls,
    run: async (args) => {
      const line = args.join(' ');
      calls.push(line);
      const prefixes = Object.keys(answers).filter((prefix) => line.startsWith(prefix));
      const key = prefixes.sort((a, b) => b.length - a.length)[0] ?? '';
      const answer = answers[key] ?? '';
      const count = used.get(key) ?? 0;
      used.set(key, count + 1);
      const one = Array.isArray(answer) ? (answer[count] ?? answer.at(-1) ?? '') : answer;
      return typeof one === 'string'
        ? { kind: 'exited', stdout: one, stderr: '', exitCode: 0 }
        : { kind: 'exited', stdout: '', ...one };
    },
  };
}

function toolsWith(git: TAnswers = {}, gh: TAnswers = {}, push: TAnswers = {}) {
  return {
    git: tool({
      'branch --show-current': 'feat/x\n',
      'remote get-url': 'git@github.com:acme/app.git\n',
      'rev-parse --verify': 'c1\n',
      'log --no-show-signature --no-merges --format=%s --reverse': 'First subject\nSecond\n',
      ...git,
    }),
    push: tool(push),
    gh: tool({
      'repo view': '{"nameWithOwner":"acme/app","defaultBranchRef":{"name":"main"}}',
      'api repos/acme/app/branches/': { exitCode: 1, stderr: 'gh: Branch not found (HTTP 404)' },
      'pr list': '[]',
      'pr create': 'https://example.test/pull/7\n',
      'pr view': '{"headRefOid":"c1","body":"evidence","comments":[]}',
      ...gh,
    }),
    wait: vi.fn(async () => undefined),
  } satisfies IPublishTools;
}

const signal = new AbortController().signal;
const resolveTarget = (tools: IPublishTools, base = 'develop') =>
  resolvePullRequestTarget(tools, '/w', base, signal);

describe('resolvePullRequestTarget', () => {
  it('pushes to where git would, and knows whose repository that is', async () => {
    expect(await resolveTarget(toolsWith(), ' develop ')).toEqual({
      repository: 'acme/app',
      base: 'develop',
      branch: 'feat/x',
      remote: 'origin',
      pushUrls: 'git@github.com:acme/app.git',
      headOwner: 'acme',
    });
    const fork = toolsWith({
      'config --get remote.pushDefault': 'mine\n',
      'config --get branch.feat/x.remote': 'origin\n',
      'remote get-url --push --all mine': 'https://github.com/me/app\nhttps://github.com/other/copy',
    });
    expect(await resolveTarget(fork)).toMatchObject({ remote: 'mine', headOwner: 'me' });
  });

  it.each([
    ['no branch is checked out', { 'branch --show-current': '' }, {}, /No branch/],
    ['the base is checked out', { 'branch --show-current': 'develop' }, {}, /branch of its own/],
    ['the default branch is checked out', { 'branch --show-current': 'main' }, {}, /of its own/],
    [
      'the base does not exist',
      {},
      { 'api repos/acme/app/git/ref/heads/develop': { exitCode: 1, stderr: 'Not Found' } },
      /has no branch develop.*Not Found/,
    ],
    [
      'the branch is one others build on',
      { 'branch --show-current': 'release/next' },
      { 'api repos/acme/app/branches/release/next --jq .protected': 'true\n' },
      /release\/next is a protected branch of acme\/app/,
    ],
    [
      'GitHub does not say whether it is',
      {},
      { 'api repos/acme/app/branches/': { exitCode: 1, stderr: 'gh: HTTP 502' } },
      /HTTP 502/,
    ],
    ['gh is not signed in', {}, { 'repo view': { exitCode: 4, stderr: 'gh auth login' } }, /auth/],
  ])('refuses when %s', async (_, git, gh, reason) => {
    await expect(resolveTarget(toolsWith(git, gh as TAnswers))).rejects.toThrow(reason);
  });
});

describe('confirmPullRequestTarget', () => {
  it('refuses a target the repository settings no longer lead to, without showing its address', async () => {
    const chosen = await resolveTarget(toolsWith());
    await confirmPullRequestTarget(toolsWith(), '/w', chosen, signal);

    const moved = [
      toolsWith({ 'config --get remote.pushDefault': 'mine\n' }),
      toolsWith({}, { 'repo view': '{"nameWithOwner":"other/app","defaultBranchRef":null}' }),
      toolsWith({ 'remote get-url': 'https://me:hunter2@elsewhere.test/acme/app.git' }),
      toolsWith({ 'remote get-url': 'git@github.com:acme/app.git\n/hunter2/app.git' }),
    ];
    for (const [index, named] of ['remote', 'repository', 'pushUrls', 'pushUrls'].entries()) {
      const refusal = confirmPullRequestTarget(moved[index]!, '/w', chosen, signal);
      await expect(refusal).rejects.toThrow(named);
      await expect(refusal).rejects.not.toThrow('hunter2');
    }
  });
});

const target: IPullRequestTarget = {
  repository: 'acme/app',
  base: 'develop',
  branch: 'feat/x',
  remote: 'origin',
  pushUrls: 'git@github.com:acme/app.git',
  headOwner: 'acme',
};
const publish = (tools: IPublishTools, overrides: object = {}) =>
  publishGoalPullRequest(tools, {
    cwd: '/w',
    target,
    startCommit: 'c0',
    commit: 'c1',
    body: 'evidence for the commit',
    sourceLine: 'for the commit',
    signal,
    ...overrides,
  });

describe('publishGoalPullRequest', () => {
  it('pushes the verified commit and nothing else, and opens a pull request', async () => {
    const tools = toolsWith();
    expect(await publish(tools)).toEqual({
      url: 'https://example.test/pull/7',
      branch: 'feat/x',
      commit: 'c1',
      opened: true,
    });
    expect(tools.push.calls).toEqual([
      '-c core.hooksPath=/dev/null push --no-follow-tags --recurse-submodules=no origin c1:refs/heads/feat/x',
    ]);
    expect(tools.gh.calls.join('\n')).toMatch(
      /pr create --repo acme\/app --base develop --head feat\/x --title First subject --body-file /,
    );
  });

  it('names the fork a branch lives in', async () => {
    const tools = toolsWith();
    await publish(tools, { target: { ...target, remote: 'mine', headOwner: 'me' } });
    expect(tools.gh.calls.join('\n')).toContain('--head me:feat/x');
  });

  it('adds the evidence to the branch’s own open pull request, once GitHub shows the commit', async () => {
    const list = JSON.stringify([
      { url: 'https://example.test/pull/2', headRepositoryOwner: { login: 'stranger' } },
      { url: 'https://example.test/pull/3', headRepositoryOwner: { login: 'Acme' } },
    ]);
    const tools = toolsWith(
      {},
      {
        'pr list': list,
        'pr view': [
          '{"headRefOid":"c0","body":"","comments":[]}',
          '{"headRefOid":"c1","body":"","comments":[]}',
        ],
      },
    );
    expect(await publish(tools)).toMatchObject({
      url: 'https://example.test/pull/3',
      opened: false,
    });
    expect(tools.wait).toHaveBeenCalledOnce();
    const said = tools.gh.calls.filter((call) => call.startsWith('pr comment'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('pull/3');
  });

  it.each([
    ['a comment', { body: '', comments: [{ body: 'recorded earlier for the commit' }] }],
    ['the pull request itself', { body: 'one\r\nfor the commit\r\n', comments: [] }],
  ])('does not repeat evidence that is already there as %s', async (_, seen) => {
    const tools = toolsWith(
      {},
      {
        'pr list': '[{"url":"u","headRepositoryOwner":{"login":"acme"}}]',
        'pr view': JSON.stringify({ headRefOid: 'c1', ...seen }),
      },
    );
    await publish(tools);
    expect(tools.gh.calls.some((call) => call.startsWith('pr comment'))).toBe(false);
  });

  it('publishes nothing once the branch has moved from the verified commit', async () => {
    const tools = toolsWith({ 'rev-parse --verify': 'c2' });
    await expect(publish(tools)).rejects.toThrow(/no longer at/);
    expect(tools.push.calls).toEqual([]);
  });

  it('publishes nothing once the run was told to stop', async () => {
    const stopped = new AbortController();
    stopped.abort();
    const tools = toolsWith();
    await expect(publish(tools, { signal: stopped.signal })).rejects.toThrow();
    expect([...tools.push.calls, ...tools.gh.calls]).toEqual([]);
  });

  it('says why a push was refused, and does not go on to the pull request', async () => {
    const tools = toolsWith({}, {}, { '-c': { exitCode: 1, stderr: 'non-fast-forward' } });
    await expect(publish(tools)).rejects.toThrow(/git push failed.*non-fast-forward/);
    expect(tools.gh.calls).toEqual([]);
  });

  it('fails when the pull request never shows the verified commit', async () => {
    const tools = toolsWith({}, { 'pr view': '{"headRefOid":"zz","body":"","comments":[]}' });
    await expect(publish(tools)).rejects.toThrow(/is at zz, not at the verified commit/);
  });
});

describe('createPublishTools', () => {
  it('names a missing tool instead of failing silently', async () => {
    const { git } = createPublishTools({ PATH: '/nowhere' });
    expect(await git.run(['--version'], { cwd: process.cwd() })).toMatchObject({
      kind: 'failed',
      reason: 'not-found',
    });
  });

  it('hands the token to the push and to gh, not to what only reads the repository', async () => {
    const tools = createPublishTools({ ...process.env, GH_TOKEN: 'secret-token' });
    // An alias runs in the environment git was started with.
    const seen = async (port: IGitProcessPort) =>
      port.run(['-c', 'alias.seen=!node -p "String(process.env.GH_TOKEN)"', 'seen'], {
        cwd: process.cwd(),
      });
    expect(await seen(tools.git)).toMatchObject({ stdout: 'undefined\n' });
    expect(await seen(tools.push)).toMatchObject({ stdout: 'secret-token\n' });
  });
});
