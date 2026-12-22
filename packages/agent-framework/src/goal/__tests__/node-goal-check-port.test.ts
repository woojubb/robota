/** The Node goal checks against a real repository and real commands. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createGitProcess } from '../../node.js';
import { createNodeGoalCheckPort } from '../node-goal-check-port.js';

const signal = new AbortController().signal;
let cwd: string;

function git(...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
}

beforeEach(() => {
  cwd = realpathSync(mkdtempSync(join(tmpdir(), 'goal-port-')));
  git('init', '--quiet');
  writeFileSync(join(cwd, 'a.txt'), 'one\n');
  writeFileSync(join(cwd, '.gitignore'), 'ignored/\n');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'start');
});

afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const port = () => createNodeGoalCheckPort(createGitProcess(), { cwd });

describe('readSource', () => {
  it('names a clean checkout by its commit alone', async () => {
    expect(await port().readSource(signal)).toEqual({
      commit: git('rev-parse', 'HEAD'),
      tree: git('rev-parse', 'HEAD^{tree}'),
      committed: true,
    });
  });

  it('sees edited, untracked and staged files, ignores ignored ones, and stages nothing', async () => {
    mkdirSync(join(cwd, 'ignored'));
    writeFileSync(join(cwd, 'ignored', 'x'), 'x');
    expect((await port().readSource(signal))?.committed).toBe(true);

    writeFileSync(join(cwd, 'new.txt'), 'new\n');
    const untracked = await port().readSource(signal);
    expect(untracked?.committed).toBe(false);
    expect(git('status', '--porcelain')).toBe('?? new.txt');

    git('add', '-A');
    git('commit', '--quiet', '-m', 'work');
    expect(await port().readSource(signal)).toMatchObject({
      tree: untracked?.tree,
      committed: true,
    });
  });

  it('sees a change the index was told to hide', async () => {
    git('update-index', '--assume-unchanged', 'a.txt');
    writeFileSync(join(cwd, 'a.txt'), 'two\n');
    expect(git('status', '--porcelain')).toBe('');
    expect((await port().readSource(signal))?.committed).toBe(false);
  });

  it('covers the whole repository from a subdirectory', async () => {
    mkdirSync(join(cwd, 'sub'));
    writeFileSync(join(cwd, 'a.txt'), 'two\n');
    const fromSub = createNodeGoalCheckPort(createGitProcess(), { cwd: join(cwd, 'sub') });
    expect((await fromSub.readSource(signal))?.committed).toBe(false);
  });

  it('answers nothing outside a repository', async () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'goal-port-none-')));
    try {
      const none = createNodeGoalCheckPort(createGitProcess(), { cwd: outside });
      expect(await none.readSource(signal)).toBeUndefined();
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('runCheck', () => {
  it('reports how the command ended and what it printed, in the workspace', async () => {
    expect(await port().runCheck('git rev-parse --show-toplevel', signal)).toMatchObject({
      exitCode: 0,
      output: expect.stringContaining(cwd.split(/[\\/]/).at(-1) ?? ''),
    });
    expect(await port().runCheck('exit 3', signal)).toMatchObject({ exitCode: 3 });
  });

  it('has no exit code for a command stopped before it ended', async () => {
    const abort = new AbortController();
    const running = port().runCheck('sleep 30', abort.signal);
    setTimeout(() => abort.abort(), 200);
    expect(await running).toMatchObject({
      exitCode: null,
      output: expect.stringContaining('Abort'),
    });
  });

  it('refuses a sandbox whose files are not on this computer', () => {
    const remote = { filesystem: 'separate' as const } as never;
    expect(() =>
      createNodeGoalCheckPort(createGitProcess(), { cwd, sandboxClient: remote }),
    ).toThrow(/on this computer/);
  });
});
