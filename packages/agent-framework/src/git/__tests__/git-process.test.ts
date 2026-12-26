/**
 * The seam against a REAL temporary repository: argv-only (metacharacters are
 * data), exit codes as data, stdin closed (a hook that reads it gets EOF), timeout / abort / missing
 * executable / oversized output as typed failures that come after git has ended, and the
 * hook-nesting environment policy.
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

import { enableOwnChildSessions, runProcessEndNow } from '@robota-sdk/agent-core/node';
import { openChildBeacon, resetChildSessionsForTesting } from '@robota-sdk/agent-core/testing';
import { DEFAULT_KILL_GRACE_MS } from '@robota-sdk/agent-os/process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { hermeticGitEnv } from '../../testing/hermetic-git-env.js';
import { createGitProcess, gitEnvironment, GIT_ENV_DENYLIST } from '../node-git-process.js';

import type { IBeaconProcess, IChildBeacon } from '@robota-sdk/agent-core/testing';
import type { ChildProcess } from 'node:child_process';
import type { TGitProcessOutcome } from '../git-process.js';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

const hermeticEnv = (): NodeJS.ProcessEnv => hermeticGitEnv(tempDir('git-home-'));

function git(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function initRepo(env: NodeJS.ProcessEnv, identity = true): string {
  const repo = tempDir('git-seam-');
  git(repo, env, 'init', '-q', '-b', 'main');
  if (identity) {
    git(repo, env, 'config', 'user.name', 'Seam Test');
    git(repo, env, 'config', 'user.email', 'seam@example.com');
  }
  writeFileSync(join(repo, 'base.txt'), 'base\n');
  git(repo, env, 'add', '--', 'base.txt');
  if (identity) git(repo, env, 'commit', '-q', '-m', 'chore: base');
  return repo;
}

function installHook(repo: string, name: string, body: string): void {
  const hooks = join(repo, '.git', 'hooks');
  mkdirSync(hooks, { recursive: true });
  const path = join(hooks, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

/** A repository with one commit and something staged for the next. */
function repoWithStagedChange(env: NodeJS.ProcessEnv): string {
  const repo = initRepo(env);
  writeFileSync(join(repo, 'new.txt'), 'new\n');
  git(repo, env, 'add', '--', 'new.txt');
  return repo;
}

describe('gitEnvironment', () => {
  it('strips the repository-redirecting variables and preserves identity and config by name', () => {
    const source: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      XDG_CONFIG_HOME: '/x',
      GIT_CONFIG_GLOBAL: '/g',
      GIT_AUTHOR_NAME: 'a',
      GIT_AUTHOR_EMAIL: 'a@x',
      GIT_COMMITTER_NAME: 'c',
      GIT_COMMITTER_EMAIL: 'c@x',
      EMAIL: 'e@x',
      GPG_TTY: '/dev/tty',
      GNUPGHOME: '/gnupg',
      SSH_AUTH_SOCK: '/sock',
    };
    for (const key of GIT_ENV_DENYLIST) source[key] = `/elsewhere/${key}`;
    const env = gitEnvironment(source);
    for (const key of GIT_ENV_DENYLIST) expect(env).not.toHaveProperty(key);
    for (const key of [
      'PATH',
      'XDG_CONFIG_HOME',
      'GIT_CONFIG_GLOBAL',
      'GIT_AUTHOR_NAME',
      'GIT_AUTHOR_EMAIL',
      'GIT_COMMITTER_NAME',
      'GIT_COMMITTER_EMAIL',
      'EMAIL',
      'GPG_TTY',
      'GNUPGHOME',
      'SSH_AUTH_SOCK',
    ]) {
      expect(env[key]).toBe(source[key]);
    }
  });

  it('forces the C locale regardless of the source environment', () => {
    // `isNotAGitRepositoryFailure` pattern-matches git's English stderr text; a host whose own LANG
    // is set to something git has translations for must not change that text.
    const source: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      LANG: 'fr_FR.UTF-8',
      LC_ALL: 'de_DE.UTF-8',
    };
    const env = gitEnvironment(source);
    expect(env.LC_ALL).toBe('C');
    expect(env.LANG).toBe('C');
  });
});

describe('createGitProcess against a real repository', () => {
  it('returns exit codes as data: diff --cached --quiet is 1 when staged, 0 when not', async () => {
    const env = hermeticEnv();
    const repo = initRepo(env);
    const port = createGitProcess({ env });
    expect(await port.run(['diff', '--cached', '--quiet'], { cwd: repo })).toMatchObject({
      kind: 'exited',
      exitCode: 0,
    });
    writeFileSync(join(repo, 'new.txt'), 'new\n');
    git(repo, env, 'add', '--', 'new.txt');
    expect(await port.run(['diff', '--cached', '--quiet'], { cwd: repo })).toMatchObject({
      kind: 'exited',
      exitCode: 1,
    });
  });

  it('passes a subject and a path with shell metacharacters as ONE element each (shell: false)', async () => {
    const env = hermeticEnv();
    const repo = initRepo(env);
    const port = createGitProcess({ env });
    const path = 'a;b c$(touch pwned-path).txt';
    const subject = 'feat: $(touch pwned) ; echo "quoted" `id` | cat > /dev/null';
    writeFileSync(join(repo, path), 'x\n');
    expect(await port.run(['add', '--', path], { cwd: repo })).toMatchObject({ exitCode: 0 });
    expect(await port.run(['commit', '-m', subject], { cwd: repo })).toMatchObject({ exitCode: 0 });
    const log = await port.run(['log', '-1', '--format=%s'], { cwd: repo });
    expect(log).toMatchObject({ kind: 'exited', exitCode: 0, stdout: `${subject}\n` });
    const status = await port.run(['status', '--porcelain=v2', '-z'], { cwd: repo });
    expect(status).toMatchObject({ kind: 'exited', exitCode: 0 });
    // Neither substitution ran: the tree holds only what git was told, and nothing named pwned.
    if (status.kind === 'exited') expect(status.stdout).not.toContain('pwned');
    const shown = await port.run(['show', '--name-only', '--format=', 'HEAD'], { cwd: repo });
    if (shown.kind === 'exited') expect(shown.stdout.trim()).toBe(path);
  });

  it('closes stdin: a git that reads it sees EOF instead of hanging', async () => {
    const env = hermeticEnv();
    const repo = initRepo(env);
    const outcome = await createGitProcess({ env }).run(['hash-object', '--stdin'], { cwd: repo });
    expect(outcome).toMatchObject({
      kind: 'exited',
      exitCode: 0,
      stdout: 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391\n', // the empty blob
    });
  });

  it('runs a pre-commit hook that reads its stdin to the end', async () => {
    const env = hermeticEnv();
    const repo = repoWithStagedChange(env);
    installHook(repo, 'pre-commit', 'cat > /dev/null\necho read > .git/stdin-ended');
    const port = createGitProcess({ env });
    const outcome = await port.run(['commit', '-m', 'feat: hooked'], { cwd: repo });
    expect(outcome).toMatchObject({ kind: 'exited', exitCode: 0 });
    expect(existsSync(join(repo, '.git', 'stdin-ended'))).toBe(true);
  });

  it('reports a missing executable as failed: not-found', async () => {
    const env = hermeticEnv();
    const repo = initRepo(env);
    const port = createGitProcess({ env, executable: join(repo, 'no-such-git') });
    const outcome = await port.run(['status'], { cwd: repo });
    expect(outcome).toMatchObject({ kind: 'failed', reason: 'not-found' });
    if (outcome.kind === 'failed') expect(outcome.detail).toContain('ENOENT');
  });

  it('reports an executable the system refuses at once as failed: not-found', async () => {
    const dir = tempDir('git-no-dir-');
    writeFileSync(join(dir, 'file'), '');
    const port = createGitProcess({ env: hermeticEnv(), executable: join(dir, 'file', 'git') });
    expect(await port.run(['status'], { cwd: dir })).toMatchObject({
      kind: 'failed',
      reason: 'not-found',
    });
  });

  it('starts nothing for a run that is aborted already', async () => {
    const port = createGitProcess({ env: hermeticEnv(), executable: 'no-such-git' });
    const outcome = await port.run(['status'], { cwd: tmpdir(), signal: AbortSignal.abort() });
    expect(outcome).toMatchObject({ kind: 'failed', reason: 'aborted' });
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31])(
    'rejects a run whose timeoutMs is %d and starts nothing',
    async (timeoutMs) => {
      vi.mocked(spawn).mockClear();
      const port = createGitProcess({ env: hermeticEnv(), executable: 'no-such-git' });
      await expect(port.run(['status'], { cwd: tmpdir(), timeoutMs })).rejects.toThrow(
        /^Configuration Error: timeoutMs must be a whole number of milliseconds/,
      );
      expect(spawn).not.toHaveBeenCalled();
    },
  );

  it('reports output past 16 MiB as failed: output-too-large', async () => {
    const env = hermeticEnv();
    const dir = tempDir('git-big-');
    // The port runs any executable with argv only, so node stands in for a git that prints too much.
    const port = createGitProcess({ env, executable: process.execPath });
    const outcome = await port.run(['-e', 'process.stdout.write(Buffer.alloc(17_000_000))'], {
      cwd: dir,
    });
    expect(outcome).toMatchObject({ kind: 'failed', reason: 'output-too-large' });
  });

  it('a hook-exported GIT_DIR does not redirect the child; GIT_CONFIG_GLOBAL still carries identity', async () => {
    const env = hermeticEnv();
    const other = initRepo(env);
    const repo = initRepo(env, false);
    writeFileSync(
      env.GIT_CONFIG_GLOBAL ?? '',
      '[commit]\n\tgpgsign = false\n[user]\n\tname = Global Identity\n\temail = global@example.com\n',
    );
    // A hook-style environment: GIT_DIR points at ANOTHER repository.
    const port = createGitProcess({
      env: { ...env, GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other },
    });
    const top = await port.run(['rev-parse', '--show-toplevel'], { cwd: repo });
    // The resolved path, printed with `/` on every platform.
    const printedRepo = realpathSync.native(repo).split(sep).join('/');
    expect(top).toMatchObject({ kind: 'exited', exitCode: 0, stdout: `${printedRepo}\n` });
    const commit = await port.run(['commit', '-m', 'feat: identity'], { cwd: repo });
    expect(commit).toMatchObject({ kind: 'exited', exitCode: 0 });
    const author = await port.run(['log', '-1', '--format=%an <%ae>'], { cwd: repo });
    expect(author).toMatchObject({ stdout: 'Global Identity <global@example.com>\n' });
    // The other repository is untouched: still exactly its base commit.
    expect(git(other, env, 'log', '--oneline').trim().split('\n')).toHaveLength(1);
  });
});

describe('a run that is stopped', () => {
  const TIMEOUT_MS = 1000;
  let beacon: IChildBeacon;

  beforeEach(async () => {
    beacon = await openChildBeacon();
    // The run's timeout and the kill grace are on this clock, which only the test moves.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });

  // Before the directories go: what a stopped git left running ends here.
  afterEach(async () => {
    vi.useRealTimers();
    resetChildSessionsForTesting();
    await beacon.close();
  });

  interface IStarted {
    readonly outcome: Promise<TGitProcessOutcome>;
    /** The process the run is held open by. */
    readonly holder: IBeaconProcess;
    abort(): void;
    isSettled(): boolean;
  }

  async function started(
    executable: string,
    args: readonly string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
  ): Promise<IStarted> {
    const controller = new AbortController();
    let settled = false;
    const outcome = createGitProcess({ env, executable })
      .run(args, { cwd, timeoutMs: TIMEOUT_MS, signal: controller.signal })
      .finally(() => (settled = true));
    return {
      outcome,
      holder: await beacon.next(),
      abort: () => controller.abort(),
      isSettled: () => settled,
    };
  }

  /** A program in git's place: the port runs any executable with argv only. */
  const startProgram = (before = ''): Promise<IStarted> =>
    started(process.execPath, ['-e', `${before}${beacon.program}`], tmpdir(), process.env);

  /** A real commit held open by its hook, once the hook runs. */
  async function startCommit(before = ''): Promise<IStarted & { commits(): number }> {
    const env = hermeticEnv();
    const repo = repoWithStagedChange(env);
    const program = join(env.HOME!, 'hook.cjs');
    writeFileSync(program, `${before}${beacon.program}`);
    // The hook leaves the repository, so that nothing but git holds it.
    installHook(repo, 'pre-commit', `cd /\nexec '${process.execPath}' '${program}'`);
    const run = await started('git', ['commit', '-m', 'feat: held'], repo, env);
    return {
      ...run,
      commits: () => git(repo, env, 'log', '--oneline').trim().split('\n').length,
    };
  }

  function exists(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Once the stop has begun: its grace stays on the clock that has stopped, so it never ends a git, and
   * the look at what is left of the group or tree goes on.
   */
  const resumeTime = (): void => void vi.useRealTimers();

  const spawned = (): ChildProcess => vi.mocked(spawn).mock.results.at(-1)!.value as ChildProcess;

  it('reports an abort as failed: aborted, once git has ended', async () => {
    const { outcome, holder, abort } = await startProgram();
    abort();
    resumeTime();
    expect(await outcome).toMatchObject({ kind: 'failed', reason: 'aborted' });
    expect(exists(holder.pid)).toBe(false);
  });

  it('reports a timeout as failed: timeout, once git has ended', async () => {
    const { outcome, holder } = await startProgram();
    vi.advanceTimersByTime(TIMEOUT_MS);
    resumeTime();
    expect(await outcome).toMatchObject({ kind: 'failed', reason: 'timeout' });
    expect(exists(holder.pid)).toBe(false);
  });

  it('commits nothing when it is stopped during a hook', async () => {
    const { outcome, abort, commits } = await startCommit();
    abort();
    resumeTime();
    expect(await outcome).toMatchObject({ kind: 'failed', reason: 'aborted' });
    expect(commits()).toBe(1);
  });

  it('does not wait for what holds the output of a git that has ended', async () => {
    // Starts the program with its own output and ends without it. Detached, since Windows would end
    // it together with the Node process that started it.
    const { outcome, holder, abort, isSettled } = await started(
      process.execPath,
      [
        '-e',
        `require('node:child_process').spawn(process.execPath, ['-e', process.argv[1]], {
          detached: true,
          stdio: ['ignore', 'inherit', 'inherit'],
          windowsHide: true,
        }).unref();`,
        beacon.program,
      ],
      tmpdir(),
      process.env,
    );
    const ended = spawned();
    if (ended.exitCode === null) await once(ended, 'exit');
    await holder.answers();
    expect(isSettled()).toBe(false);
    abort();
    expect(await outcome).toMatchObject({ kind: 'failed', reason: 'aborted' });
    await holder.answers();
  });

  // Windows ends the whole tree by force: there is no signal to handle.
  describe.skipIf(process.platform === 'win32')('by a signal', () => {
    it('is not reported while git still cleans up', async () => {
      const { outcome, holder, abort, isSettled } = await startProgram(
        `process.on('SIGTERM', () => undefined);`,
      );
      abort();
      await holder.answers();
      expect(isSettled()).toBe(false);
      holder.release();
      expect(await outcome).toMatchObject({ kind: 'failed', reason: 'aborted' });
    });

    it('leaves the hook of a git without a session of its own to end by itself', async () => {
      const { outcome, holder, abort } = await startCommit();
      abort();
      await outcome;
      await holder.answers();
    });

    it('ends the hook too where git has a session of its own', async () => {
      enableOwnChildSessions();
      const { outcome, holder, abort } = await startCommit();
      abort();
      resumeTime();
      expect(await outcome).toMatchObject({ kind: 'failed', reason: 'aborted' });
      expect(exists(holder.pid)).toBe(false);
    });

    it('kills a hook that ignores the signal after the grace, and only then reports', async () => {
      enableOwnChildSessions();
      const { outcome, holder, abort, isSettled } = await startCommit(
        `process.on('SIGTERM', () => undefined);`,
      );
      const ended = once(spawned(), 'exit');
      abort();
      await ended;
      await holder.answers();
      expect(isSettled()).toBe(false);
      await vi.advanceTimersByTimeAsync(DEFAULT_KILL_GRACE_MS);
      await holder.gone;
      // One more look at the group, which is empty by now or given up on.
      await vi.advanceTimersByTimeAsync(DEFAULT_KILL_GRACE_MS);
      expect(await outcome).toMatchObject({ kind: 'failed', reason: 'aborted' });
    });

    it('ends such a hook with this process when that ends within the grace', async () => {
      enableOwnChildSessions();
      const { holder, abort } = await startCommit(`process.on('SIGTERM', () => undefined);`);
      const ended = once(spawned(), 'exit');
      abort();
      await ended;
      await holder.answers();
      runProcessEndNow();
      await holder.gone;
    });
  });

  it.runIf(process.platform === 'win32')('ends the hook with git on Windows', async () => {
    const { outcome, holder, abort } = await startCommit();
    abort();
    resumeTime();
    expect(await outcome).toMatchObject({ kind: 'failed', reason: 'aborted' });
    await holder.gone;
  });
});
