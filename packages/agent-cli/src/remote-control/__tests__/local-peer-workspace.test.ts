/**
 * How two sessions on one host are related by workspace, over REAL git repositories.
 *
 * A stubbed git would show that the module compares the strings it was handed. What has to hold is
 * that the reader's own reading of the filesystem decides the relation, so these cases build the
 * repositories, worktrees and clones the relation names.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  createLocalGitEnvironment,
  createLocalGitRunner,
  hashOriginUrl,
  judgeWorkspaceRelation as judge,
  readWorkspaceClaim as readWith,
} from '../local-peer-workspace.js';
import { git, testGit } from './local-git-fixture.js';

import type { IWorkspaceClaim } from '../local-peer-workspace.js';

const scratch: string[] = [];
afterAll(() => {
  while (scratch.length > 0) rmSync(scratch.pop() as string, { recursive: true, force: true });
});

function directory(): string {
  // The native resolution spells the path as git prints it, also where the temporary directory
  // is named by a short alias.
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'peer-workspace-')));
  scratch.push(dir);
  return dir;
}

function repository(origin?: string): string {
  const dir = directory();
  git(dir, 'init', '-q');
  // The message names the directory: two identical empty commits in one second share a hash.
  git(dir, 'commit', '-q', '--allow-empty', '-m', `root ${dir}`);
  if (origin !== undefined) git(dir, 'remote', 'add', 'origin', origin);
  return dir;
}

const readWorkspaceClaim = (dir: string) => readWith(dir, testGit);
const judgeWorkspaceRelation = (own: IWorkspaceClaim | undefined, claimed: unknown) =>
  judge(own, claimed, readWorkspaceClaim);

describe('the relation the reader computes', () => {
  it('two sessions in one worktree are same-worktree', async () => {
    const repo = repository();
    const subdirectory = path.join(repo, 'packages');
    mkdirSync(subdirectory);
    const own = await readWorkspaceClaim(repo);
    const peer = await readWorkspaceClaim(subdirectory);
    expect(await judgeWorkspaceRelation(own, peer)).toEqual({
      relation: 'same-worktree',
      claim: 'verified',
    });
  });

  it('two worktrees of one repository are same-repo', async () => {
    const repo = repository();
    const worktree = path.join(directory(), 'second');
    git(repo, 'worktree', 'add', '-q', worktree);
    expect(
      await judgeWorkspaceRelation(
        await readWorkspaceClaim(repo),
        await readWorkspaceClaim(worktree),
      ),
    ).toEqual({
      relation: 'same-repo',
      claim: 'verified',
    });
  });

  it('two clones of one repository are same-repo', async () => {
    const repo = repository();
    const clone = path.join(directory(), 'clone');
    git(path.dirname(clone), 'clone', '-q', repo, clone);
    expect(
      await judgeWorkspaceRelation(await readWorkspaceClaim(repo), await readWorkspaceClaim(clone)),
    ).toEqual({
      relation: 'same-repo',
      claim: 'verified',
    });
  });

  it('different repositories are different-repo', async () => {
    expect(
      await judgeWorkspaceRelation(
        await readWorkspaceClaim(repository()),
        await readWorkspaceClaim(repository()),
      ),
    ).toEqual({ relation: 'different-repo', claim: 'verified' });
  });

  it('a non-git directory is unknown, and publishes no claim', async () => {
    const plain = directory();
    expect(await readWorkspaceClaim(plain)).toBeUndefined();
    expect(await judgeWorkspaceRelation(await readWorkspaceClaim(repository()), undefined)).toEqual(
      {
        relation: 'unknown',
        claim: 'absent',
      },
    );
    // The reader outside git cannot relate itself to anything either.
    expect(await judgeWorkspaceRelation(undefined, await readWorkspaceClaim(repository()))).toEqual(
      {
        relation: 'unknown',
        claim: 'verified',
      },
    );
  });
});

describe('a claim is verified, not trusted', () => {
  it('does not believe a claim naming another repository’s root commits', async () => {
    const own = await readWorkspaceClaim(repository());
    const theirs = await readWorkspaceClaim(repository());
    // A peer that says it sits in an unrelated repository while claiming OUR history.
    const forged = { ...theirs!, rootCommits: own!.rootCommits };
    expect(await judgeWorkspaceRelation(own, forged)).toEqual({
      relation: 'unknown',
      claim: 'mismatched',
    });
  });

  it('does not believe a claim naming our worktree through a path that does not resolve to it', async () => {
    const repo = repository();
    const link = path.join(directory(), 'link');
    symlinkSync(repo, link);
    const own = await readWorkspaceClaim(repo);
    expect(await judgeWorkspaceRelation(own, { ...own!, worktreePath: link })).toEqual({
      relation: 'unknown',
      claim: 'mismatched',
    });
  });

  it('does not believe a claim whose path is not a git worktree at all', async () => {
    const own = await readWorkspaceClaim(repository());
    expect(await judgeWorkspaceRelation(own, { ...own!, worktreePath: directory() })).toEqual({
      relation: 'unknown',
      claim: 'mismatched',
    });
  });

  it('does not believe a claim whose origin differs from the one the reader reads', async () => {
    const repo = repository('https://example.invalid/a/b.git');
    const own = await readWorkspaceClaim(repo);
    expect(
      await judgeWorkspaceRelation(own, { ...own!, originUrlHash: hashOriginUrl('https://x/y') }),
    ).toEqual({ relation: 'unknown', claim: 'mismatched' });
  });

  it('treats a malformed claim as mismatched rather than as absent', async () => {
    expect(await judgeWorkspaceRelation(undefined, { worktreePath: 42 })).toEqual({
      relation: 'unknown',
      claim: 'mismatched',
    });
  });
});

describe('reading a workspace never reaches the network', () => {
  /** A partial clone whose HEAD object is missing, with a transport that leaves a marker if used. */
  function promisorRepository(marker: string): string {
    const dir = directory();
    git(dir, 'init', '-q');
    git(dir, 'config', 'core.repositoryformatversion', '1');
    git(dir, 'config', 'extensions.partialClone', 'origin');
    git(dir, 'config', 'remote.origin.url', 'ssh://example.invalid/repo');
    git(dir, 'config', 'remote.origin.promisor', 'true');
    git(dir, 'config', 'core.sshCommand', `sh -c 'touch "${marker}"' --`);
    const branch = git(dir, 'symbolic-ref', 'HEAD');
    writeFileSync(path.join(dir, '.git', branch), `${'1'.repeat(40)}\n`);
    return dir;
  }

  it('does not fetch a missing object, and publishes no claim it could not read', async () => {
    const marker = path.join(directory(), 'fetched');
    const repo = promisorRepository(marker);
    const claim = await readWorkspaceClaim(repo);
    expect(existsSync(marker)).toBe(false);
    expect(claim).toBeUndefined();
  });
});

describe('local Git child environment', () => {
  it('keeps required host paths while excluding product and secret environment values', () => {
    const childEnvironment = createLocalGitEnvironment({
      PATH: '/usr/bin',
      HOME: '/tmp/fixture-home',
      TMPDIR: '/tmp',
      PRODUCT_USER_STATE_DIR: '/tmp/fixture-state',
      PRODUCT_PROVIDER_API_KEY: 'must-not-propagate',
      LEGACY_SECRET: 'must-not-propagate',
      GIT_DIR: '/unexpected/repository',
    });

    expect(childEnvironment).toEqual({
      PATH: '/usr/bin',
      HOME: '/tmp/fixture-home',
      TMPDIR: '/tmp',
      GIT_NO_LAZY_FETCH: '1',
    });
    expect(JSON.stringify(childEnvironment)).not.toContain('must-not-propagate');
  });
});

describe('git that cannot answer is not an empty repository', () => {
  it('claims an empty root set only for a repository with no commits', async () => {
    const dir = directory();
    git(dir, 'init', '-q');
    expect(await readWorkspaceClaim(dir)).toEqual({ worktreePath: dir, rootCommits: [] });
  });

  it('publishes no claim when reading history fails', async () => {
    // HEAD names a commit the object store does not have: git answers, and the answer is an error.
    const repo = repository();
    const branch = git(repo, 'symbolic-ref', 'HEAD');
    writeFileSync(path.join(repo, '.git', branch), `${'2'.repeat(40)}\n`);
    expect(await readWorkspaceClaim(repo)).toBeUndefined();
  });
});

describe('a git call has a deadline', () => {
  it('counts a git that outlives it as no answer', async () => {
    // `cat-file --batch` waits for input that never comes, so only the deadline can end it.
    const bounded = createLocalGitRunner({ timeoutMs: 1 });
    expect(await bounded(repository(), ['cat-file', '--batch'])).toBeUndefined();
  });
});

describe('the origin is published only as a hash of its normalized form', () => {
  it('equates the spellings of one remote and drops credentials', async () => {
    const canonical = hashOriginUrl('https://github.com/owner/repo');
    expect(hashOriginUrl('https://user:secret@GitHub.com/owner/repo.git/')).toBe(canonical);
    expect(hashOriginUrl('git@github.com:owner/repo.git')).toBe(canonical);
    expect(hashOriginUrl('ssh://git@github.com/owner/repo')).toBe(canonical);
    expect(hashOriginUrl('https://github.com/owner/other')).not.toBe(canonical);
    expect(canonical).not.toContain('github');
  });

  it('carries the hash in the claim, never the URL', async () => {
    const claim = await readWorkspaceClaim(repository('https://token@example.invalid/a/b.git'));
    expect(JSON.stringify(claim)).not.toContain('token');
    expect(claim?.originUrlHash).toBe(hashOriginUrl('https://example.invalid/a/b'));
  });
});
