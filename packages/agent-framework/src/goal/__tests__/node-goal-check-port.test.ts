/** The Node goal checks against a real repository and real commands. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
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
      source: {
        commit: git('rev-parse', 'HEAD'),
        tree: git('rev-parse', 'HEAD^{tree}'),
        committed: true,
        branch: git('branch', '--show-current'),
      },
      uncommitted: [],
    });
    git('checkout', '--quiet', '--detach');
    expect((await port().readSource(signal))?.source.branch).toBeUndefined();
  });

  it('sees edited, untracked and staged files, ignores ignored ones, and stages nothing', async () => {
    mkdirSync(join(cwd, 'ignored'));
    writeFileSync(join(cwd, 'ignored', 'x'), 'x');
    expect((await port().readSource(signal))?.source.committed).toBe(true);

    writeFileSync(join(cwd, 'new.txt'), 'new\n');
    const untracked = await port().readSource(signal);
    expect(untracked).toMatchObject({ source: { committed: false }, uncommitted: ['new.txt'] });
    expect(git('status', '--porcelain')).toBe('?? new.txt');

    git('add', '-A');
    git('commit', '--quiet', '-m', 'work');
    expect((await port().readSource(signal))?.source).toMatchObject({
      tree: untracked?.source.tree,
      committed: true,
    });
  });

  it.each(['--assume-unchanged', '--skip-worktree'])(
    'sees a change the index was told to hide with %s',
    async (flag) => {
      git('update-index', flag, 'a.txt');
      writeFileSync(join(cwd, 'a.txt'), 'changed\n');
      expect(git('status', '--porcelain')).toBe('');
      expect((await port().readSource(signal))?.uncommitted).toEqual(['a.txt']);
    },
  );

  it('sees an edit of the same size made right after the commit', async () => {
    for (let round = 0; round < 5; round++) {
      writeFileSync(join(cwd, 'a.txt'), `${round}a\n`);
      git('commit', '--quiet', '-am', 'round');
      writeFileSync(join(cwd, 'a.txt'), `${round}b\n`);
      expect((await port().readSource(signal))?.uncommitted).toEqual(['a.txt']);
    }
  });

  it('covers the whole repository from a subdirectory, hidden and embedded changes included', async () => {
    const app = join(cwd, 'app');
    mkdirSync(join(app, 'lib'), { recursive: true });
    writeFileSync(join(app, 'b.txt'), 'one\n');
    git('-C', join(app, 'lib'), 'init', '--quiet');
    writeFileSync(join(app, 'lib', 'x.txt'), 'one\n');
    git('-C', join(app, 'lib'), 'add', '-A');
    git('-C', join(app, 'lib'), 'commit', '--quiet', '-m', 'lib');
    git('-c', 'advice.addEmbeddedRepo=false', 'add', '-A');
    git('commit', '--quiet', '-m', 'app');
    git('update-index', '--skip-worktree', 'app/b.txt');
    writeFileSync(join(app, 'b.txt'), 'two\n');
    writeFileSync(join(cwd, 'a.txt'), 'two\n');
    const fromApp = await createNodeGoalCheckPort(createGitProcess(), { cwd: app }).readSource(
      signal,
    );
    expect(fromApp).toEqual(await port().readSource(signal));
    expect(fromApp?.uncommitted).toEqual([
      'a.txt',
      'app/b.txt',
      expect.stringContaining('app/lib (a repository of its own'),
    ]);
  });

  it('takes a file git calls clean for clean, though its line endings would be written anew', async () => {
    writeFileSync(join(cwd, 'run.bat'), 'echo\r\n');
    // Older than the index, so git trusts what the index says of it.
    utimesSync(join(cwd, 'run.bat'), 1_700_000_000, 1_700_000_000);
    git('-c', 'core.autocrlf=false', 'add', '-A');
    git('commit', '--quiet', '-m', 'crlf');
    writeFileSync(join(cwd, '.gitattributes'), '*.bat text eol=crlf\n');
    git('add', '.gitattributes');
    git('commit', '--quiet', '-m', 'attributes');
    expect(git('status', '--porcelain')).toBe('');
    expect((await port().readSource(signal))?.source.committed).toBe(true);
  });

  describe('with a repository inside it', () => {
    const inner = (...args: string[]) => git('-C', join(cwd, 'lib'), ...args);
    beforeEach(() => {
      mkdirSync(join(cwd, 'lib'));
      inner('init', '--quiet');
      writeFileSync(join(cwd, 'lib', 'x.txt'), 'one\n');
      inner('add', '-A');
      inner('commit', '--quiet', '-m', 'lib');
    });

    it('sees changes inside a submodule, which the outer commit cannot hold', async () => {
      writeFileSync(join(cwd, '.gitmodules'), '[submodule "lib"]\n\tpath = lib\n\turl = ./lib\n');
      git('add', '-A');
      git('commit', '--quiet', '-m', 'submodule');
      const clean = await port().readSource(signal);
      expect(clean?.source.committed).toBe(true);

      writeFileSync(join(cwd, 'lib', 'x.txt'), 'two\n');
      const changed = await port().readSource(signal);
      expect(changed?.uncommitted).toContain('lib/x.txt');
      expect(changed?.source.tree).not.toBe(clean?.source.tree);
    });

    it('does not take a repository committed as a bare link for committed files', async () => {
      git('-c', 'advice.addEmbeddedRepo=false', 'add', '-A');
      git('commit', '--quiet', '-m', 'embedded');
      const reading = await port().readSource(signal);
      expect(reading?.source.committed).toBe(false);
      expect(reading?.uncommitted[0]).toContain('lib (a repository of its own');
    });
  });

  it('answers nothing outside a repository or before its first commit', async () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'goal-port-none-')));
    try {
      const none = createNodeGoalCheckPort(createGitProcess(), { cwd: outside });
      expect(await none.readSource(signal)).toBeUndefined();
      execFileSync('git', ['init', '--quiet'], { cwd: outside });
      expect(await none.readSource(signal)).toBeUndefined();
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('says what git says about a repository it cannot read', async () => {
    writeFileSync(join(cwd, '.git', 'config'), 'not a config\n');
    await expect(port().readSource(signal)).rejects.toThrow(/config/);
  });
});

describe('isPartOf', () => {
  it('tells an earlier commit from a new one', async () => {
    const start = git('rev-parse', 'HEAD');
    git('commit', '--quiet', '--allow-empty', '-m', 'next');
    const next = git('rev-parse', 'HEAD');
    expect(await port().isPartOf(start, next, signal)).toBe(true);
    expect(await port().isPartOf(next, start, signal)).toBe(false);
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

  it('keeps the end of both streams, so warnings on one do not push errors off the other', async () => {
    writeFileSync(
      join(cwd, 'noisy.mjs'),
      "console.log('x'.repeat(9000) + 'the error'); console.error('w'.repeat(9000));process.exit(1);",
    );
    const { output, exitCode } = await port().runCheck('node noisy.mjs', signal);
    expect(exitCode).toBe(1);
    expect(output).toContain('the error');
    expect(output.length).toBeLessThan(4000);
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
