import { describe, expect, it } from 'vitest';

import { createPublishTools, publishGoalPullRequest } from '../goal-pull-request.js';

import type { IGitProcessPort } from '@robota-sdk/agent-framework';

type TAnswers = Record<string, string | { exitCode: number; stderr: string }>;

/** Answers by the first matching prefix of the joined arguments; an unanswered call prints nothing. */
function tool(answers: TAnswers): IGitProcessPort & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    run: async (args) => {
      const line = args.join(' ');
      calls.push(line);
      const key = Object.keys(answers).find((prefix) => line.startsWith(prefix));
      const answer = key === undefined ? '' : answers[key]!;
      return typeof answer === 'string'
        ? { kind: 'exited', stdout: answer, stderr: '', exitCode: 0 }
        : { kind: 'exited', stdout: '', ...answer };
    },
  };
}

const input = { cwd: '/w', base: 'develop', startCommit: 'c0', commit: 'c1', body: 'evidence' };
const git = (answers: TAnswers = {}) =>
  tool({
    'branch --show-current': 'feat/x\n',
    'rev-parse HEAD': 'c1\n',
    'log --reverse': 'First subject\nSecond subject\n',
    ...answers,
  });
const gh = (answers: TAnswers = {}) =>
  tool({
    'pr list': '[]',
    'pr create': 'https://example.test/pull/7\n',
    'pr view': '{"headRefOid":"c1"}',
    ...answers,
  });

describe('publishGoalPullRequest', () => {
  it('pushes the verified commit itself and opens a pull request with the evidence', async () => {
    const tools = { git: git(), gh: gh() };
    expect(await publishGoalPullRequest(tools, input)).toEqual({
      url: 'https://example.test/pull/7',
      branch: 'feat/x',
      commit: 'c1',
      opened: true,
    });
    expect(tools.git.calls).toContain('push --no-verify origin c1:refs/heads/feat/x');
    expect(tools.gh.calls).toContain(
      'pr create --base develop --head feat/x --title First subject --body evidence',
    );
  });

  it('adds the evidence to the branch’s open pull request instead of opening another', async () => {
    const tools = {
      git: git({ 'config branch.feat/x.remote': 'fork\n' }),
      gh: gh({ 'pr list': '[{"url":"https://example.test/pull/3"}]' }),
    };
    expect(await publishGoalPullRequest(tools, input)).toMatchObject({
      url: 'https://example.test/pull/3',
      opened: false,
    });
    expect(tools.git.calls).toContain('push --no-verify fork c1:refs/heads/feat/x');
    expect(tools.gh.calls).toContain('pr comment https://example.test/pull/3 --body evidence');
  });

  it.each([
    ['there is no branch', { 'branch --show-current': '' }, /no branch/],
    ['the branch is the base', { 'branch --show-current': 'develop' }, /branch of its own/],
    ['the branch moved after the checks', { 'rev-parse HEAD': 'c2' }, /no longer at/],
  ])('publishes nothing when %s', async (_, answers, reason) => {
    const tools = { git: git(answers), gh: gh() };
    await expect(publishGoalPullRequest(tools, input)).rejects.toThrow(reason);
    expect(tools.git.calls.some((call) => call.startsWith('push'))).toBe(false);
    expect(tools.gh.calls).toEqual([]);
  });

  it('says why a push was refused, and does not go on to the pull request', async () => {
    const tools = { git: git({ push: { exitCode: 1, stderr: 'non-fast-forward' } }), gh: gh() };
    await expect(publishGoalPullRequest(tools, input)).rejects.toThrow(/non-fast-forward/);
    expect(tools.gh.calls).toEqual([]);
  });

  it('fails when the pull request is not at the verified commit', async () => {
    const tools = { git: git(), gh: gh({ 'pr view': '{"headRefOid":"zz"}' }) };
    await expect(publishGoalPullRequest(tools, input)).rejects.toThrow(
      /not at the verified commit/,
    );
  });
});

describe('createPublishTools', () => {
  it('names a missing tool instead of failing silently', async () => {
    const { git: missing } = createPublishTools({ PATH: '/nowhere' });
    expect(await missing.run(['--version'], { cwd: process.cwd() })).toMatchObject({
      kind: 'failed',
      reason: 'not-found',
    });
  });
});
