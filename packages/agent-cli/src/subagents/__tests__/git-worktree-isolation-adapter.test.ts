import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { makeCanonicalTempDir } from '../../__tests__/helpers/temporary-directory.js';
import { GitWorktreeIsolationAdapter } from '../git-worktree-isolation-adapter.js';

const tempRepos: string[] = [];

afterEach(() => {
  for (const repo of tempRepos.splice(0)) {
    rmSync(repo, { recursive: true, force: true });
  }
});

function createGitRepo(): string {
  const repo = makeCanonicalTempDir('test-product-worktree-test-');
  tempRepos.push(repo);
  runGit(repo, ['init']);
  runGit(repo, ['config', 'user.email', 'test@example.com']);
  runGit(repo, ['config', 'user.name', 'test-product Agent Test']);
  writeFileSync(join(repo, 'README.md'), 'initial\n');
  runGit(repo, ['add', 'README.md']);
  runGit(repo, ['commit', '-m', 'initial']);
  return repo;
}

function runGit(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore', env: createGitEnvironment() });
}

function readGit(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: createGitEnvironment(),
  });
}

function createGitEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) {
      delete env[key];
    }
  }
  return env;
}

describe('GitWorktreeIsolationAdapter', () => {
  it(
    'creates and removes a clean git worktree',
    () => {
      const repo = createGitRepo();
      const adapter = new GitWorktreeIsolationAdapter({ worktreeDir: '.test-product/worktrees', branchPrefix: 'test-product', environment: createGitEnvironment() });

      const worktree = adapter.prepare({ taskId: 'agent_1', cwd: repo });

      expect(worktree.repoRoot).toBe(repo);
      expect(worktree.worktreePath).toContain(join('.test-product', 'worktrees'));
      expect(worktree.branchName).toContain('test-product/agent_1');
      expect(worktree.baseRevision).toMatch(/^[0-9a-f]{40}$/);
      expect(worktree.parentStatus).toBe('');
      expect(existsSync(worktree.worktreePath)).toBe(true);
      expect(adapter.isClean(worktree)).toBe(true);

      adapter.remove(worktree);

      expect(existsSync(worktree.worktreePath)).toBe(false);
    },
  );

  it(
    'ignores inherited Git hook environment variables',
    () => {
      const repo = createGitRepo();
      // Stands for the repository whose hook started the process: its variables outrank `cwd`.
      const hooked = createGitRepo();
      const adapter = new GitWorktreeIsolationAdapter({
        worktreeDir: '.test-product/worktrees',
        branchPrefix: 'test-product',
        environment: {
          ...createGitEnvironment(),
          GIT_DIR: join(hooked, '.git'),
          GIT_WORK_TREE: hooked,
        },
      });

      const worktree = adapter.prepare({ taskId: 'agent_1', cwd: repo });

      expect(worktree.repoRoot).toBe(repo);
      expect(worktree.parentStatus).toBe('');
      expect(readGit(hooked, ['branch', '--list', 'test-product/*'])).toBe('');

      adapter.remove(worktree);
    },
  );

  it(
    'retries when a generated branch name already exists',
    () => {
      const repo = createGitRepo();
      runGit(repo, ['branch', 'test-product/agent_1-fixed']);
      const ids = ['fixed', 'second'];
      const adapter = new GitWorktreeIsolationAdapter({worktreeDir: '.test-product/worktrees', branchPrefix: 'test-product', environment: createGitEnvironment(),
        idFactory: () => ids.shift() ?? 'fallback',
      });

      const worktree = adapter.prepare({ taskId: 'agent_1', cwd: repo });

      expect(worktree.branchName).toBe('test-product/agent_1-second');
      expect(worktree.worktreePath).toContain('agent_1-second');

      adapter.remove(worktree);
    },
  );

  it(
    'detects dirty worktrees so the SDK runner can preserve them',
    () => {
      const repo = createGitRepo();
      const adapter = new GitWorktreeIsolationAdapter({ worktreeDir: '.test-product/worktrees', branchPrefix: 'test-product', environment: createGitEnvironment() });

      const worktree = adapter.prepare({ taskId: 'agent_1', cwd: repo });
      writeFileSync(join(worktree.worktreePath, 'dirty.txt'), 'dirty\n');

      expect(adapter.isClean(worktree)).toBe(false);
      expect(adapter.getStatus(worktree)).toContain('?? dirty.txt');
    },
  );

  it.each([
    ['its branch is checked out', []],
    ['HEAD is back at the base', ['checkout', '--detach', 'HEAD~1']],
  ])('counts a commit as work to preserve when %s', (_where, afterCommit) => {
    const repo = createGitRepo();
    const adapter = new GitWorktreeIsolationAdapter({ worktreeDir: '.test-product/worktrees', branchPrefix: 'test-product', environment: createGitEnvironment() });

    const worktree = adapter.prepare({ taskId: 'agent_1', cwd: repo });
    writeFileSync(join(worktree.worktreePath, 'work.txt'), 'done\n');
    runGit(worktree.worktreePath, ['add', 'work.txt']);
    runGit(worktree.worktreePath, ['commit', '-m', 'work']);
    if (afterCommit.length > 0) runGit(worktree.worktreePath, afterCommit);

    expect(readGit(worktree.worktreePath, ['status', '--porcelain'])).toBe('');
    expect(adapter.isClean(worktree)).toBe(false);
    expect(adapter.getStatus(worktree)).toBe(
      `No longer at base ${worktree.baseRevision?.slice(0, 12)}; commits since: 1\n`,
    );
  });

  it('counts a worktree moved back behind its base as changed, with no commits', () => {
    const repo = createGitRepo();
    runGit(repo, ['commit', '--allow-empty', '-m', 'second']);
    const adapter = new GitWorktreeIsolationAdapter({ worktreeDir: '.test-product/worktrees', branchPrefix: 'test-product', environment: createGitEnvironment() });

    const worktree = adapter.prepare({ taskId: 'agent_1', cwd: repo });
    runGit(worktree.worktreePath, ['reset', '--hard', 'HEAD~1']);

    expect(adapter.isClean(worktree)).toBe(false);
    expect(adapter.getStatus(worktree)).toContain('commits since: 0');
  });

  it.each([
    ['its branch went with it', [['update-ref', '-d', 'HEAD']]],
    ['its branch is still at the base', [['checkout', '--orphan', 'fresh'], ['rm', '-rf', '.']]],
  ])('counts a worktree whose HEAD names no commit as changed when %s', (_where, steps) => {
    const repo = createGitRepo();
    const adapter = new GitWorktreeIsolationAdapter({ worktreeDir: '.test-product/worktrees', branchPrefix: 'test-product', environment: createGitEnvironment() });

    const worktree = adapter.prepare({ taskId: 'agent_1', cwd: repo });
    for (const step of steps) runGit(worktree.worktreePath, step);

    expect(adapter.isClean(worktree)).toBe(false);
    expect(adapter.getStatus(worktree)).toContain('No longer at base');
  });

  it(
    'resolves the repository root from a nested directory',
    () => {
      const repo = createGitRepo();
      const nested = join(repo, 'packages', 'nested');
      mkdirSync(nested, { recursive: true });
      const adapter = new GitWorktreeIsolationAdapter({ worktreeDir: '.test-product/worktrees', branchPrefix: 'test-product', environment: createGitEnvironment() });

      const worktree = adapter.prepare({ taskId: 'agent_1', cwd: nested });

      expect(worktree.repoRoot).toBe(repo);
      expect(existsSync(worktree.worktreePath)).toBe(true);

      adapter.remove(worktree);
    },
  );

  it(
    'allows dirty parent checkouts while surfacing parent status',
    () => {
      const repo = createGitRepo();
      writeFileSync(join(repo, 'README.md'), 'changed\n');
      const adapter = new GitWorktreeIsolationAdapter({ worktreeDir: '.test-product/worktrees', branchPrefix: 'test-product', environment: createGitEnvironment() });

      const worktree = adapter.prepare({ taskId: 'agent_1', cwd: repo });

      expect(worktree.parentStatus).toContain(' M README.md');
      expect(adapter.isClean(worktree)).toBe(true);

      adapter.remove(worktree);
    },
  );

  it(
    'creates a worktree from detached HEAD',
    () => {
      const repo = createGitRepo();
      runGit(repo, ['checkout', '--detach', 'HEAD']);
      const adapter = new GitWorktreeIsolationAdapter({ worktreeDir: '.test-product/worktrees', branchPrefix: 'test-product', environment: createGitEnvironment() });

      const worktree = adapter.prepare({ taskId: 'agent_1', cwd: repo });

      expect(existsSync(worktree.worktreePath)).toBe(true);
      expect(worktree.branchName).toContain('test-product/agent_1');

      adapter.remove(worktree);
    },
  );

  it(
    'fails with an actionable message outside a git repository',
    () => {
      const directory = makeCanonicalTempDir('test-product-nongit-test-');
      tempRepos.push(directory);
      const adapter = new GitWorktreeIsolationAdapter({ worktreeDir: '.test-product/worktrees', branchPrefix: 'test-product', environment: createGitEnvironment() });

      expect(() => adapter.prepare({ taskId: 'agent_1', cwd: directory })).toThrow(
        'Worktree isolation requires a Git repository',
      );
    },
  );
});
