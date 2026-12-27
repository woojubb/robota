/**
 * The Node host's goal checks: git for the source, and the session's own shell tool for a command, so
 * a check is confined, timed out and killed exactly as the agent's commands are.
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { createShellTool } from '@robota-sdk/agent-tools/node';

import { gitFailureMessage } from '../git/git-process.js';
import { isNotAGitRepositoryFailure } from '../git/project-status-read.js';
import {
  innerPath,
  linkedRepositories,
  readInnerSettings,
  readSettings,
  withoutHooks,
} from '../git/repository-settings.js';

import type {
  IGoalCheckPort,
  IGoalCheckPortContext,
  IGoalSourceReading,
} from './goal-check-port.js';
import type { IGitProcessPort } from '../git/git-process.js';
import type { ISettingsReading } from '../git/repository-settings.js';
import type { IToolInvocationResult } from '@robota-sdk/agent-tools';

/** The longest the shell tool lets one command run. */
const GOAL_CHECK_TIMEOUT_MS = 600_000;
const PATHS_PER_CALL = 200;
/** What stands between the two streams in the shell tool's output. */
const STDERR_MARK = '\nstderr:\n';
const STREAM_TAIL_LENGTH = 1_900;

type TGit = (...args: string[]) => Promise<string>;

/** The paths of a `-z` listing. */
const paths = (listing: string): string[] => listing.split('\0').filter(Boolean);

/**
 * Makes the scratch index tell of every change: the repository's own index may carry flags that hide
 * one. A sparse checkout's absent files keep their flag, since their absence is not a change.
 */
async function showHiddenEntries(git: TGit, root: string): Promise<void> {
  const hidden: Record<string, string[]> = {};
  for (const entry of paths(await git('ls-files', '-v', '-z'))) {
    const tag = entry[0] ?? '';
    const path = entry.slice(2);
    const flags = [
      ...(tag !== tag.toUpperCase() ? ['--no-assume-unchanged'] : []),
      ...(tag.toUpperCase() === 'S' && existsSync(join(root, path)) ? ['--no-skip-worktree'] : []),
    ];
    for (const flag of flags) (hidden[flag] ??= []).push(path);
  }
  for (const [flag, list] of Object.entries(hidden)) {
    for (let start = 0; start < list.length; start += PATHS_PER_CALL) {
      await git('update-index', flag, '--', ...list.slice(start, start + PATHS_PER_CALL));
    }
  }
}

/**
 * Reads the repository at `cwd` through a scratch index, which sees every change and leaves what is
 * staged alone. A repository inside it is read the same way: its files are not in the outer commit,
 * only the commit it is at, so changes there are named here as uncommitted.
 */
async function readRepository(
  port: IGitProcessPort,
  cwd: string,
  signal: AbortSignal,
  settings: ISettingsReading,
  path = '',
): Promise<Omit<IGoalSourceReading, 'settings'>> {
  if (path === '') await readSettings(port, cwd, path, settings, signal);
  const head = await port.run(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], {
    cwd,
    signal,
  });
  // Exit code 1 is a repository without a commit; anything else git says is a repository it cannot read.
  if (head.kind === 'exited' && (head.exitCode === 1 || isNotAGitRepositoryFailure(head.stderr))) {
    return { uncommitted: [] };
  }
  const directory = await mkdtemp(join(tmpdir(), 'goal-source-'));
  const indexFile = join(directory, 'index');
  // Everything after the first question is asked at the repository's root, so it covers all of it and
  // every path is told from there, wherever in it the session works.
  let root = cwd;
  const run = async (args: readonly string[], options: { indexFile?: string }): Promise<string> => {
    const outcome = await port.run(args, { cwd: root, signal, ...options });
    const failure = gitFailureMessage(args[0] ?? '', outcome);
    if (failure !== undefined || outcome.kind !== 'exited') {
      throw new Error(`The working tree cannot be read: ${failure}`);
    }
    return outcome.stdout;
  };
  const line = async (...args: string[]): Promise<string> => (await run(args, {})).trim();
  const git: TGit = (...args) => run(args, { indexFile });
  const links = async (): Promise<string[]> =>
    linkedRepositories(root, await git('ls-files', '--stage', '-z'));
  try {
    root = await line('rev-parse', '--show-toplevel');
    const commit = await line('rev-parse', '--verify', 'HEAD^{commit}');
    const branch = await line('branch', '--show-current');
    const ownIndex = resolve(root, await line('rev-parse', '--git-path', 'index'));
    if (existsSync(ownIndex)) {
      await copyFile(ownIndex, indexFile);
      // git compares a file's time with the index's to tell whether it may have changed since; a copy
      // that looked newer would hide an edit made in the same second.
      const { atime, mtime } = await stat(ownIndex);
      await utimes(indexFile, atime, mtime);
    } else {
      await git('read-tree', commit);
    }
    // Those of the index about to be compared: the repository's own one may be gone.
    for (const link of await links()) {
      await readInnerSettings(port, join(root, link), innerPath(path, link), settings, signal);
    }
    await showHiddenEntries(git, root);
    await git('add', '--all');

    const uncommitted = paths(
      await git(
        'diff-index',
        '--cached',
        '--name-only',
        '--ignore-submodules=none',
        '-z',
        commit,
        '--',
      ),
    );
    let tree = (await git('write-tree')).trim();
    const declared = await port.run(
      [
        'config',
        '--file',
        join(root, '.gitmodules'),
        '--get-regexp',
        String.raw`^submodule\..*\.path$`,
      ],
      { cwd, signal },
    );
    const modules = new Set(
      declared.kind === 'exited'
        ? declared.stdout.split('\n').map((entry) => entry.slice(entry.indexOf(' ') + 1))
        : [],
    );
    for (const link of await links()) {
      const inner = join(root, link);
      await readInnerSettings(port, inner, innerPath(path, link), settings, signal);
      const reading = await readRepository(port, inner, signal, settings, innerPath(path, link));
      const undeclared = !modules.has(link);
      if (reading.source === undefined || (reading.source.committed && !undeclared)) continue;
      uncommitted.push(
        ...(undeclared
          ? [`${link} (a repository of its own, so its files are not in this commit)`]
          : reading.uncommitted.map((file) => `${link}/${file}`)),
      );
      tree = createHash('sha256').update(`${tree}\0${link}\0${reading.source.tree}`).digest('hex');
    }
    return {
      source: {
        commit,
        tree,
        committed: uncommitted.length === 0,
        ...(branch !== '' ? { branch } : {}),
      },
      uncommitted,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** The end of each stream: errors go to either, and one must not push the other out. */
function endOfStreams(output: string): string {
  const mark = output.indexOf(STDERR_MARK);
  if (mark < 0) return output;
  const end = (text: string): string =>
    text.length <= STREAM_TAIL_LENGTH ? text : `…${text.slice(-STREAM_TAIL_LENGTH)}`;
  return end(output.slice(0, mark)) + STDERR_MARK + end(output.slice(mark + STDERR_MARK.length));
}

export function createNodeGoalCheckPort(
  gitProcess: IGitProcessPort,
  context: IGoalCheckPortContext,
): IGoalCheckPort {
  const git = withoutHooks(gitProcess);
  const { cwd, sandboxClient, shellExecutable } = context;
  if (sandboxClient !== undefined && sandboxClient.filesystem !== 'shared') {
    throw new Error(
      "A goal's checks need the workspace on this computer, not in a remote sandbox.",
    );
  }
  const shell = createShellTool({
    cwd,
    ...(sandboxClient !== undefined ? { sandboxClient } : {}),
    ...(shellExecutable !== undefined ? { shellExecutable } : {}),
  });

  return {
    async readSource(signal, expected) {
      const settings: ISettingsReading = { expected, found: new Map() };
      const reading = await readRepository(git, cwd, signal, settings);
      return { ...reading, settings: Object.fromEntries(settings.found) };
    },

    async isPartOf(commit, tip, signal) {
      const outcome = await git.run(['merge-base', '--is-ancestor', commit, tip], { cwd, signal });
      if (outcome.kind === 'exited' && outcome.exitCode <= 1) return outcome.exitCode === 0;
      throw new Error(gitFailureMessage('merge-base', outcome));
    },

    async runCheck(command, signal) {
      const startedAt = Date.now();
      const parameters = { command, timeout: GOAL_CHECK_TIMEOUT_MS };
      const { data } = await shell.execute(parameters, {
        toolName: shell.schema.name,
        sessionId: context.sessionId,
        parameters,
        signal,
      });
      const result = JSON.parse(String(data)) as IToolInvocationResult;
      return {
        exitCode: result.success ? (result.exitCode ?? null) : null,
        durationMs: Date.now() - startedAt,
        output: [endOfStreams(result.output), result.error].filter(Boolean).join('\n'),
      };
    },
  };
}
