import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  cleanupTestProductRuntimes,
  createTestProductRuntime,
} from '../../__tests__/helpers/product-runtime.js';
import { goalRunOptions } from '../goal-run-options.js';

import type { IGitProcessPort, IHeadlessGoalRun } from '@robota-sdk/agent-framework';
import type { IGoalState } from '@robota-sdk/agent-interface/session';
import type { IGoalRunSetting } from '../goal-run-options.js';

afterEach(cleanupTestProductRuntimes);

const source = { commit: 'c1', tree: 't1', committed: true, branch: 'feat/x' };
const goal: IGoalState = {
  id: 'g',
  objective: 'fix it',
  status: 'satisfied',
  stopReason: 'satisfied',
  iterations: 1,
  maxIterations: 5,
  startedAt: '2026-01-02T00:00:00.000Z',
  progress: [],
  requirements: { checks: ['x'], commit: true },
  startedFrom: { ...source, commit: 'c0' },
  verification: { iteration: 1, passed: true, source, checks: [] },
};
const ended = (overrides: Partial<IGoalState> = {}): IHeadlessGoalRun => ({
  sessionId: 's1',
  goal: { ...goal, ...overrides },
  reply: 'done',
  history: [],
});

/** Every tool answers what a repository on `branch` with a pushed `c1` would. */
function setting(overrides: Partial<IGoalRunSetting> = {}, branch = 'feat/x'): IGoalRunSetting {
  const port = (answer: (line: string) => string): IGitProcessPort => ({
    run: async (args) => ({
      kind: 'exited',
      stdout: answer(args.join(' ')),
      stderr: '',
      exitCode: 0,
    }),
  });
  return {
    productRuntime: createTestProductRuntime(),
    cwd: '/w',
    args: {
      goalMaxIterations: undefined,
      goalPr: 'develop',
      goalChecks: ['x'],
      noSessionPersistence: false,
    },
    argv: ['--goal', 'fix it', '--goal-check', 'x', '--goal-pr', 'develop', '--language', 'a b'],
    permissionMode: 'acceptEdits',
    restricted: true,
    signal: new AbortController().signal,
    publishTools: {
      git: port((line) =>
        line.startsWith('branch') ? branch : line.startsWith('rev-parse') ? 'c1' : 'a/b/c',
      ),
      push: port(() => ''),
      gh: port((line) =>
        line.startsWith('repo view')
          ? '{"nameWithOwner":"acme/app","defaultBranchRef":{"name":"main"}}'
          : line.startsWith('pr list')
            ? '[]'
            : line.startsWith('pr view')
              ? '{"headRefOid":"c1","body":"","comments":[]}'
              : 'https://example.test/pull/1',
      ),
      wait: vi.fn(),
    },
    ...overrides,
  };
}

describe('goalRunOptions', () => {
  it('asks for a commit only when the result is to be published', async () => {
    expect((await goalRunOptions(setting())).requirements).toEqual({ checks: ['x'], commit: true });
    const plain = setting();
    expect(
      (await goalRunOptions({ ...plain, args: { ...plain.args, goalPr: undefined } })).requirements,
    ).toEqual({ checks: ['x'] });
  });

  it('refuses a run that could never be published before it starts', async () => {
    await expect(goalRunOptions(setting({}, 'main'))).rejects.toThrow(/branch of its own/);
    await expect(
      goalRunOptions(setting(), { ...goal, requirements: { checks: ['x'] } }),
    ).rejects.toThrow(/not told to commit/);
  });

  it('publishes a satisfied goal', async () => {
    const { onEnded } = await goalRunOptions(setting());
    expect(await onEnded?.(ended())).toMatchObject({
      data: { pullRequest: { url: 'https://example.test/pull/1', commit: 'c1', opened: true } },
    });
  });

  it('publishes only where the person pointed the run when it started', async () => {
    const started = setting();
    const tools = started.publishTools!;
    let remote = 'git@example.test:acme/app.git';
    const git: IGitProcessPort = {
      run: async (args, options) =>
        args[0] === 'remote'
          ? { kind: 'exited', stdout: remote, stderr: '', exitCode: 0 }
          : tools.git.run(args, options),
    };
    const push = vi.fn(tools.push.run);
    const { onEnded } = await goalRunOptions({
      ...started,
      publishTools: { ...tools, git, push: { run: push } },
    });
    remote = 'git@example.test:other/app.git';
    const addition = await onEnded?.(ended());
    expect(addition).toMatchObject({ failed: true });
    expect(addition?.text).toContain('changed while the goal ran');
    expect(push).not.toHaveBeenCalled();
  });

  it('says that a goal at its limits is over, and how the session goes on', async () => {
    const { onEnded } = await goalRunOptions(setting());
    const stopped = ended({ status: 'stopped', stopReason: 'max-iterations' });
    const addition = await onEnded?.(stopped);
    expect(addition?.text).toContain('this goal is over');
    expect(addition?.text).toContain('--resume s1 --goal <objective>');
    expect(addition?.data).not.toHaveProperty('continueWith');
  });

  it('names a command that goes on with the same goal the same way, publishing included', async () => {
    const { onEnded } = await goalRunOptions(setting());
    const addition = await onEnded?.(ended({ status: 'active', verification: undefined }));
    expect(addition?.data?.['continueWith']).toBe(
      "test-product --resume s1 --goal-continue --goal-pr=develop '--language=a b'",
    );
    expect(addition?.failed).toBeUndefined();
  });

  it('fails the run when the verified commit could not be published, and says how to repeat it', async () => {
    const stop = new AbortController();
    const { onEnded } = await goalRunOptions(setting({ signal: stop.signal }));
    stop.abort();
    const addition = await onEnded?.(ended());
    expect(addition).toMatchObject({ failed: true });
    expect(addition?.text).toContain('Commit c1 on feat/x is verified, but no pull request');
    expect(addition?.data?.['continueWith']).toContain('--goal-continue');
  });

  it('gives no command to resume a session that was not saved', async () => {
    const base = setting({}, 'feat/x');
    const { onEnded } = await goalRunOptions({
      ...base,
      args: { ...base.args, noSessionPersistence: true },
    });
    const addition = await onEnded?.(ended({ status: 'active' }));
    expect(addition?.data).not.toHaveProperty('continueWith');
    expect(addition?.text).not.toContain('--resume');
  });

  it('says so when a commit the goal asked for stays unpublished', async () => {
    const base = setting();
    const { onEnded } = await goalRunOptions(
      { ...base, args: { ...base.args, goalPr: undefined, goalChecks: undefined } },
      goal,
    );
    expect((await onEnded?.(ended()))?.text).toContain('Commit c1 on feat/x is not published');
  });
});
