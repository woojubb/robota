/**
 * Real git for the workspace-claim suites, independent of the machine it runs on: no global or
 * system configuration, and no deadline on a read, so only the child's own exit decides.
 */

import { execFileSync } from 'node:child_process';
import { devNull } from 'node:os';

import { createLocalGitRunner } from '../local-peer-workspace.js';

/** Reads workspaces as the product does, without its deadline and without system configuration. */
export const testGit = createLocalGitRunner({
  timeoutMs: 0,
  gitEnvironment: { GIT_CONFIG_NOSYSTEM: '1' },
});

/** Run git to build a fixture. No inherited `GIT_*` state, so a run inside a hook stays in `cwd`. */
export function git(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    {
      cwd,
      env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  ).trim();
}
