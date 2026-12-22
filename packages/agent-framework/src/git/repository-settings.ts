/**
 * The git settings a repository is used with, so a host can tell whether an agent changed them.
 *
 * git runs programs its settings name (a clean filter, an ssh command, a credential helper) and goes
 * to the places they name. After an agent worked in a repository, a host that runs git there itself
 * first makes sure that these are still the settings the person had. Only the repository's own count:
 * the person's are out of a confined agent's reach, and any other agent needs no git to run a program.
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { gitFailureMessage } from './git-process.js';

import type { IGitProcessPort } from './git-process.js';

/**
 * The settings of each repository by its path, '' for the one the reading starts from: every name with
 * a digest of its values. Neither holds a credential, which a value and an address in a name can.
 */
export type TRepositorySettings = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** One reading of a repository and of those inside it. */
export interface ISettingsReading {
  /** What the settings must be; undefined when there is nothing to hold them against yet. */
  readonly expected: TRepositorySettings | undefined;
  readonly found: Map<string, Record<string, string>>;
}

/**
 * What an agent's ordinary work changes, and what names neither a program nor a place. Where the
 * branch is published is held separately, and the host runs no hook wherever they are. Any other name
 * is refused, since git gives new names a meaning.
 */
const MAY_CHANGE = new RegExp(
  `^(?:${[
    '(?:user|author|committer|branch|advice|color)\\..*',
    'core\\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode)',
    'core\\.(?:symlinks|autocrlf|eol|safecrlf|quotepath|hookspath)',
    'commit\\.(?:gpgsign|verbose)',
    'fetch\\.prune(?:tags)?',
    'init\\.defaultbranch',
    // The filter for large files writes them itself, the first even when the host's git runs it.
    'lfs\\.(?:repositoryformatversion|.*\\.access)',
    'merge\\.(?:ff|conflictstyle)',
    'pull\\.(?:ff|rebase)',
    'push\\.(?:default|autosetupremote)',
    'rebase\\.(?:autosquash|autostash|updaterefs)',
    'rerere\\.(?:enabled|autoupdate)',
  ].join('|')})$`,
);
const OWN_SCOPES = ['local', 'worktree'];
/** An address in the name of a setting, up to the last part of the name. */
const ADDRESS = /:\/\/.*(?=\.[^.]*$)/;
const GITLINK_MODE = '160000';
const DIGEST_LENGTH = 16;
const LISTED_SETTINGS = 10;

/** The same git with nothing of the repository's that it runs unasked: its file monitor and its hooks. */
export function withoutHooks(git: IGitProcessPort): IGitProcessPort {
  const nothing = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null'];
  return { run: (args, options) => git.run([...nothing, ...args], options) };
}

/** The repositories a listing of the index links to: submodules, and others committed as a link. */
export function linkedRepositories(root: string, stagedListing: string): string[] {
  return stagedListing
    .split('\0')
    .filter((entry) => entry.startsWith(GITLINK_MODE))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1))
    .filter((path) => existsSync(join(root, path, '.git')));
}

export const innerPath = (path: string, link: string): string =>
  path === '' ? link : `${path}/${link}`;

function digests(listing: string): Record<string, string> {
  const values = new Map<string, string[]>();
  const parts = listing.split('\0');
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const [scope = '', entry = ''] = parts.slice(at, at + 2);
    const [key = ''] = entry.split('\n', 1);
    if (!OWN_SCOPES.includes(scope) || MAY_CHANGE.test(key)) continue;
    const name = key.replace(ADDRESS, '://…');
    values.set(name, [...(values.get(name) ?? []), entry]);
  }
  return Object.fromEntries(
    [...values].map(([name, entries]) => [
      name,
      createHash('sha256').update(entries.join('\0')).digest('hex').slice(0, DIGEST_LENGTH),
    ]),
  );
}

function refuseChanged(path: string, { expected, found }: ISettingsReading): void {
  if (expected === undefined) return;
  const before = Object.hasOwn(expected, path) ? (expected[path] ?? {}) : {};
  const now = found.get(path) ?? {};
  const changed = [...new Set([...Object.keys(before), ...Object.keys(now)])]
    .filter((name) => before[name] !== now[name])
    .sort();
  if (changed.length === 0) return;
  const more = changed.length - LISTED_SETTINGS;
  throw new Error(
    `The git settings of ${path === '' ? 'the repository' : path} changed since the goal started: ` +
      `${changed.slice(0, LISTED_SETTINGS).join(', ')}${more > 0 ? ` and ${more} more` : ''}. ` +
      'git can run a program or go elsewhere through them, so nothing is verified or published until ' +
      'they are as they were. If you changed them yourself, push the work yourself or start a new session.',
  );
}

/**
 * Reads the settings of the repository at `cwd`, and throws when they are not the expected ones. It
 * comes before any other use of git there, since a setting can even make git fetch what it looks up.
 */
export async function readSettings(
  git: IGitProcessPort,
  cwd: string,
  path: string,
  reading: ISettingsReading,
  signal: AbortSignal,
): Promise<void> {
  const outcome = await git.run(['config', '--list', '--show-scope', '-z'], { cwd, signal });
  const failure = gitFailureMessage('config', outcome);
  if (failure !== undefined || outcome.kind !== 'exited') throw new Error(failure);
  reading.found.set(path, digests(outcome.stdout));
  refuseChanged(path, reading);
}

/**
 * The same for a repository inside another one and for those inside it. git looks into them by itself,
 * with their own settings, as soon as it compares the outer one's files with its index.
 */
export async function readInnerSettings(
  git: IGitProcessPort,
  cwd: string,
  path: string,
  reading: ISettingsReading,
  signal: AbortSignal,
): Promise<void> {
  if (reading.found.has(path)) return;
  const ask = async (...args: string[]): Promise<string> => {
    const outcome = await git.run(args, { cwd, signal });
    const failure = gitFailureMessage(args[0] ?? '', outcome);
    if (failure !== undefined || outcome.kind !== 'exited') throw new Error(failure);
    return outcome.stdout;
  };
  // With a `.git` it cannot use, git answers for the outer repository.
  if ((await ask('rev-parse', '--show-prefix')).trim() !== '') {
    throw new Error(`The working tree cannot be read: ${path}/.git is not a repository.`);
  }
  await readSettings(git, cwd, path, reading, signal);
  for (const link of linkedRepositories(cwd, await ask('ls-files', '--stage', '-z'))) {
    await readInnerSettings(git, join(cwd, link), innerPath(path, link), reading, signal);
  }
}
