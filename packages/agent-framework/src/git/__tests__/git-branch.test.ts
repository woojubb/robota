import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it, afterEach } from 'vitest';

import { linkDirectory } from '../../testing/directory-link.js';
import { canMakeFifos, modesTakeAccessAway } from '../../testing/host-capabilities.js';
import { resolveGitBranchFromNodeHost } from '../git-branch.js';

const TMP_BASE = realpathSync(mkdtempSync(join(tmpdir(), 'agent-git-branch-test-')));

/** A directory whose repository is on `branch`, so a search that comes up to it answers with that. */
function repository(name: string, branch: string): string {
  const root = join(TMP_BASE, name);
  mkdirSync(join(root, '.git'), { recursive: true });
  writeFileSync(join(root, '.git', 'HEAD'), `ref: refs/heads/${branch}\n`, 'utf8');
  return root;
}

/** For fixtures that take access away with a mode, which does nothing for root and on Windows. */
const itWhereModesHold = it.skipIf(!modesTakeAccessAway());

describe('resolveGitBranchFromNodeHost', () => {
  afterEach(() => {
    rmSync(TMP_BASE, { recursive: true, force: true });
  });

  it('resolves the current branch from a git repository', () => {
    const cwd = repository('repo', 'feat/status-line');

    expect(resolveGitBranchFromNodeHost(cwd)).toBe('feat/status-line');
  });

  it('follows a .git file to the directory it names', () => {
    const gitDir = join(TMP_BASE, 'worktree-meta');
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/linked\n', 'utf8');
    const cwd = join(TMP_BASE, 'worktree');
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(cwd, '.git'), 'gitdir: ../worktree-meta\n', 'utf8');

    expect(resolveGitBranchFromNodeHost(cwd)).toBe('linked');
  });

  it('passes over a .git that is a link', () => {
    const target = join(TMP_BASE, 'real-meta');
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'HEAD'), 'ref: refs/heads/through-link\n', 'utf8');
    const cwd = join(repository('around-link', 'enclosing'), 'linked');
    mkdirSync(cwd);
    linkDirectory(target, join(cwd, '.git'));

    expect(resolveGitBranchFromNodeHost(cwd)).toBe('enclosing');
  });

  it.skipIf(!canMakeFifos())(
    'passes over a .git that is a FIFO without waiting for a writer (where the host has FIFOs)',
    () => {
      const cwd = join(repository('around-fifo', 'enclosing'), 'piped');
      mkdirSync(cwd);
      execFileSync('mkfifo', [join(cwd, '.git')]);
      expect(lstatSync(join(cwd, '.git')).isFIFO()).toBe(true);

      expect(resolveGitBranchFromNodeHost(cwd)).toBe('enclosing');
    },
  );

  itWhereModesHold(
    'resolves a .git directory that can be entered but not listed (where a mode takes access away)',
    () => {
      const cwd = repository('unlisted', 'unlisted');
      const gitDir = join(cwd, '.git');
      chmodSync(gitDir, 0o311);
      try {
        expect(() => readdirSync(gitDir)).toThrow(/EACCES/);
        expect(resolveGitBranchFromNodeHost(cwd)).toBe('unlisted');
      } finally {
        chmodSync(gitDir, 0o755);
      }
    },
  );

  itWhereModesHold(
    'moves on to the parent past a directory it cannot search (where a mode takes access away)',
    () => {
      const outer = repository('outer', 'outer');
      const locked = join(outer, 'locked');
      const cwd = join(locked, 'inner');
      mkdirSync(cwd, { recursive: true });
      // Readable but not searchable: nothing under it can be opened or even looked at.
      chmodSync(locked, 0o600);
      try {
        expect(() => lstatSync(cwd)).toThrow(/EACCES/);
        expect(resolveGitBranchFromNodeHost(cwd)).toBe('outer');
      } finally {
        chmodSync(locked, 0o755);
      }
    },
  );

  itWhereModesHold(
    'stops at a .git it cannot read instead of showing an enclosing repository branch (where a mode takes access away)',
    () => {
      const outer = repository('enclosing', 'enclosing');
      const elsewhere = repository('elsewhere', 'elsewhere');
      const cwd = join(outer, 'nested');
      mkdirSync(cwd, { recursive: true });
      const dotGit = join(cwd, '.git');
      writeFileSync(dotGit, `gitdir: ${join(elsewhere, '.git')}\n`, 'utf8');
      expect(resolveGitBranchFromNodeHost(cwd)).toBe('elsewhere');
      chmodSync(dotGit, 0o000);
      try {
        expect(() => readFileSync(dotGit)).toThrow(/EACCES/);
        expect(resolveGitBranchFromNodeHost(cwd)).toBeUndefined();
      } finally {
        chmodSync(dotGit, 0o644);
      }
    },
  );

  it('returns undefined outside a git repository', () => {
    const cwd = join(TMP_BASE, 'plain');
    mkdirSync(cwd, { recursive: true });

    expect(resolveGitBranchFromNodeHost(cwd, { ceiling: TMP_BASE })).toBeUndefined();
    // With no ceiling the search goes on to the root, and what this machine has above answers.
    expect(resolveGitBranchFromNodeHost(cwd)).toBe(resolveGitBranchFromNodeHost(dirname(TMP_BASE)));
  });

  it('looks neither in its ceiling nor above it, unless it starts there', () => {
    const outer = repository('ceiling', 'above');
    const cwd = join(outer, 'a', 'b');
    mkdirSync(cwd, { recursive: true });

    expect(resolveGitBranchFromNodeHost(cwd)).toBe('above');
    expect(resolveGitBranchFromNodeHost(cwd, { ceiling: outer })).toBeUndefined();
    expect(resolveGitBranchFromNodeHost(cwd, { ceiling: join(outer, 'a') })).toBeUndefined();
    expect(resolveGitBranchFromNodeHost(outer, { ceiling: outer })).toBe('above');
  });
});
