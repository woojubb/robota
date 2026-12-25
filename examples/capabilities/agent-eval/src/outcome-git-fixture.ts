import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { gitEnvironment } from './outcome-coding-image.js';

/** Makes `root` a repository with one commit of all its files, reading no git setup of the host. */
export function commitFixture(root: string): void {
  const env = {
    ...gitEnvironment(),
    HOME: root,
    XDG_CONFIG_HOME: root,
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const git = (...args: string[]): void => {
    execFileSync('git', ['-C', root, ...args], { env, stdio: 'pipe' });
  };
  git('init', '--quiet');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@example.invalid');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'fixture');
}

/** Runs `body` while the environment names another repository, as a git hook leaves it. */
export async function withForeignGitDir<T>(body: () => T | Promise<T>): Promise<T> {
  const other = mkdtempSync(join(tmpdir(), 'git-fixture-other-'));
  const ambient = process.env.GIT_DIR;
  try {
    writeFileSync(join(other, 'other.txt'), 'x\n');
    commitFixture(other);
    process.env.GIT_DIR = join(other, '.git');
    return await body();
  } finally {
    if (ambient === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = ambient;
    rmSync(other, { recursive: true, force: true });
  }
}
