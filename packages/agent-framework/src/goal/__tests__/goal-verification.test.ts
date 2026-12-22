import { describe, expect, it, vi } from 'vitest';

import {
  GOAL_CHECK_OUTPUT_LIMIT,
  commitStartProblem,
  formatGoalVerification,
  verifyGoal,
} from '../index.js';

import type { IGoalCheckPort } from '../index.js';
import type { IGoalSource } from '@robota-sdk/agent-interface/session';

const START: IGoalSource = { commit: 'c0', tree: 't0', committed: true, branch: 'feat/x' };
const WORKED: IGoalSource = { commit: 'c1', tree: 't1', committed: true, branch: 'feat/x' };

/** Sources are read in order, the last one repeating; each command exits with the code given. */
function port(
  sources: (IGoalSource | Error | undefined)[],
  exitCodes: Record<string, number | null> = {},
) {
  let reads = 0;
  return {
    readSource: vi.fn(async () => {
      const source = sources[Math.min(reads++, sources.length - 1)];
      if (source instanceof Error) throw source;
      if (source === undefined) return { uncommitted: [] };
      return { source, uncommitted: source.committed ? [] : ['a.ts', 'lib/b.ts'] };
    }),
    isPartOf: vi.fn(async (commit: string) => ['c0', 'older'].includes(commit)),
    runCheck: vi.fn(async (command: string) => ({
      exitCode: exitCodes[command] ?? (command in exitCodes ? null : 0),
      durationMs: 5,
      output: `ran ${command}`,
    })),
  } satisfies IGoalCheckPort;
}

const input = (overrides: Partial<Parameters<typeof verifyGoal>[1]> = {}) => ({
  requirements: { checks: ['lint', 'test'] },
  iteration: 3,
  startedFrom: START,
  signal: new AbortController().signal,
  ...overrides,
});

describe('verifyGoal', () => {
  it('passes only when every check exits 0, and records what it ran on', async () => {
    const host = port([WORKED]);
    expect(await verifyGoal(host, input())).toEqual({
      iteration: 3,
      passed: true,
      source: WORKED,
      checks: [
        { command: 'lint', exitCode: 0, durationMs: 5, output: 'ran lint' },
        { command: 'test', exitCode: 0, durationMs: 5, output: 'ran test' },
      ],
    });
  });

  it.each([
    ['a failing exit code', 1],
    ['a command that never ended by itself', null],
  ])('fails on %s and runs nothing after it', async (_, exitCode) => {
    const host = port([WORKED], { lint: exitCode });
    const verification = await verifyGoal(host, input());
    expect(verification.passed).toBe(false);
    expect(verification.checks.map((check) => check.command)).toEqual(['lint']);
  });

  it('fails when the source is no longer the one the checks started on', async () => {
    const verification = await verifyGoal(port([WORKED, { ...WORKED, tree: 't2' }]), input());
    expect(verification).toMatchObject({
      passed: false,
      problem: expect.stringContaining('changed'),
    });
    expect(verification.checks).toHaveLength(2);
  });

  it.each([
    ['uncommitted changes, naming them', { ...WORKED, committed: false }, 'a.ts, lib/b.ts'],
    ['no commit since the start', START, 'Nothing was committed'],
    ['a rewind to an older commit', { ...START, commit: 'older' }, 'Nothing was committed'],
    ['work on another branch', { ...WORKED, branch: 'main' }, 'started on branch feat/x'],
    ['no repository', undefined, 'no commit'],
  ])('with a commit required, refuses %s before running a check', async (_, source, problem) => {
    const host = port([source]);
    const verification = await verifyGoal(
      host,
      input({ requirements: { checks: ['test'], commit: true } }),
    );
    expect(verification).toMatchObject({
      passed: false,
      problem: expect.stringContaining(problem),
    });
    expect(host.runCheck).not.toHaveBeenCalled();
  });

  it.each([
    ['before', [new Error('sub/ has no commit')]],
    ['after', [WORKED, new Error('sub/ has no commit')]],
  ])('gives a source that cannot be read %s the checks back to the agent', async (_, sources) => {
    expect(await verifyGoal(port(sources), input())).toMatchObject({
      passed: false,
      problem: 'sub/ has no commit',
    });
  });

  it('keeps the end of a long output, where a failure is explained', async () => {
    const host = port([WORKED]);
    host.runCheck.mockResolvedValue({
      exitCode: 1,
      durationMs: 1,
      output: `${'x'.repeat(GOAL_CHECK_OUTPUT_LIMIT * 2)}the reason`,
    });
    const output = (await verifyGoal(host, input())).checks[0]?.output ?? '';
    expect(output.endsWith('the reason')).toBe(true);
    expect(output.length).toBeLessThanOrEqual(GOAL_CHECK_OUTPUT_LIMIT + 1);
  });

  it('never keeps half a character', async () => {
    const host = port([WORKED]);
    const output = `${'🚀'.repeat(GOAL_CHECK_OUTPUT_LIMIT)}x`;
    host.runCheck.mockResolvedValue({ exitCode: 1, durationMs: 1, output });
    const kept = (await verifyGoal(host, input())).checks[0]?.output ?? '';
    expect(kept.slice(1, 3)).toBe('🚀');
  });

  it('stops between commands once aborted, with no verdict', async () => {
    const abort = new AbortController();
    const host = port([WORKED]);
    host.runCheck.mockImplementation(async () => {
      abort.abort();
      return { exitCode: 0, durationMs: 1, output: '' };
    });
    await expect(verifyGoal(host, input({ signal: abort.signal }))).rejects.toThrow();
    expect(host.runCheck).toHaveBeenCalledOnce();
  });
});

describe('commitStartProblem', () => {
  it.each([
    ['a clean checkout of a branch', { source: START, uncommitted: [] }, undefined],
    [
      'what is not committed yet',
      { source: { ...START, committed: false }, uncommitted: ['n'] },
      /clean checkout; not committed: n\./,
    ],
    [
      'a detached commit',
      { source: { commit: 'c', tree: 't', committed: true }, uncommitted: [] },
      /branch/,
    ],
    ['no repository', { uncommitted: [] }, /git repository/],
  ])('judges %s', (_, reading, problem) => {
    if (problem === undefined) expect(commitStartProblem(reading)).toBeUndefined();
    else expect(commitStartProblem(reading)).toMatch(problem);
  });
});

describe('formatGoalVerification', () => {
  it('names the source, each command and how it ended', () => {
    const text = formatGoalVerification({
      iteration: 1,
      passed: false,
      source: { commit: 'a'.repeat(40), tree: 'b'.repeat(40), committed: false },
      checks: [
        { command: 'pnpm lint', exitCode: 0, durationMs: 1200, output: '' },
        { command: 'pnpm test', exitCode: null, durationMs: 600_000, output: '' },
      ],
    });
    expect(text.split('\n')).toEqual([
      `Goal checks did not pass on commit ${'a'.repeat(12)} with uncommitted changes (tree ${'b'.repeat(12)}).`,
      '  exit 0 (1.2s): pnpm lint',
      '  did not finish (600.0s): pnpm test',
    ]);
  });
});
