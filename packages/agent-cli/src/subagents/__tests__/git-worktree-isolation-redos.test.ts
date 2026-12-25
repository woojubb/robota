/**
 * `GitWorktreeIsolationAdapter`'s path-segment sanitiser, on hostile input.
 *
 * The pump is delivered through the public `idFactory` option, which feeds `normalizeShortId` →
 * `sanitizePathSegment`. `-` is inside the class that sanitiser KEEPS, so a long dash run survives the collapse
 * and reaches the edge trim. `normalizeShortId` truncates to 8 characters afterwards, so the resulting worktree
 * is ordinary and `prepare()` completes normally.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { GitWorktreeIsolationAdapter } from '../git-worktree-isolation-adapter.js';

const PUMP = 200_000;

const tempRepos: string[] = [];

afterEach(() => {
  for (const repo of tempRepos.splice(0)) rmSync(repo, { recursive: true, force: true });
});

function gitEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) delete env[key];
  }
  return env;
}

function runGit(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore', env: gitEnvironment() });
}

function createGitRepo(): string {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-worktree-redos-')));
  tempRepos.push(repo);
  runGit(repo, ['init']);
  runGit(repo, ['config', 'user.email', 'test@example.com']);
  runGit(repo, ['config', 'user.name', 'test-product Agent Test']);
  writeFileSync(join(repo, 'README.md'), 'initial\n');
  runGit(repo, ['add', 'README.md']);
  runGit(repo, ['commit', '-m', 'initial']);
  return repo;
}

describe('git worktree path segment sanitiser', () => {
  function preparedBranch(repo: string, shortId: string): string {
    const adapter = new GitWorktreeIsolationAdapter({worktreeDir: '.test-product/worktrees', branchPrefix: 'test-product', environment: gitEnvironment(),  idFactory: () => shortId });
    const worktree = adapter.prepare({ taskId: 'agent_1', cwd: repo });
    expect(existsSync(worktree.worktreePath)).toBe(true);
    adapter.remove(worktree);
    return worktree.branchName;
  }

  it('sanitises a pumped dash run', () => {
    const branchName = preparedBranch(createGitRepo(), `x${'-'.repeat(PUMP)}y`);
    expect(branchName).toMatch(/^test-product\/agent_1-x-{7}$/);
  });

  it('keeps the sanitised segment for ordinary input', () => {
    const repo = createGitRepo();
    const adapter = new GitWorktreeIsolationAdapter({worktreeDir: '.test-product/worktrees', branchPrefix: 'test-product', environment: gitEnvironment(),  idFactory: () => '--unique-identifier--' });
    const worktree = adapter.prepare({ taskId: '  weird/job id  ', cwd: repo });
    expect(worktree.branchName).toBe('test-product/weird-job-id-unique-i');
    adapter.remove(worktree);
  });

  it('reduces an all-separator id to the fallback segment, as before', () => {
    const repo = createGitRepo();
    // `&` collapses to a single `-`, the edges are trimmed, and 8 characters are kept.
    expect(preparedBranch(repo, `-${'&'.repeat(1_000)}-a-`)).toBe('test-product/agent_1-a');
    expect(preparedBranch(repo, '---')).toBe('test-product/agent_1-agent');
  });
});
