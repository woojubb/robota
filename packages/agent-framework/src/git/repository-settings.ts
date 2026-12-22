/**
 * The git settings a repository is used with, so a host can tell whether an agent changed them.
 *
 * git runs programs its settings name (a clean filter, an ssh command, a credential helper) and goes
 * to the places they name. After an agent worked in a repository, a host that runs git there itself
 * first makes sure that these are still the settings the person had.
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { gitFailureMessage } from './git-process.js';
import { isNotAGitRepositoryFailure } from './project-status-read.js';

import type { IGitProcessPort } from './git-process.js';

/**
 * Each setting with a digest of its values; one of a repository inside the first carries its path.
 * Neither holds a credential, which a value and an address in a name can.
 */
export type TRepositorySettings = Readonly<Record<string, string>>;

/** The repositories read so far, by path, and what their settings must be. */
export interface ISettingsReading {
  /** Undefined when there is nothing to hold them against yet. */
  readonly expected?: TRepositorySettings | undefined;
  readonly found: Map<string, TRepositorySettings>;
}

/** The file system monitor and the hooks of a repository are programs too, and no setting tells of a hook. */
export const RUN_NOTHING = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null'];

/** They name neither a program nor a place, or not one the host relies on, and an agent's work changes them. */
const HARMLESS = /^(?:user|author|committer|branch|advice|color)\./;
const CREDENTIAL_IN_ADDRESS = /\/\/[^/]*@/g;
const GITLINK_MODE = '160000';
const DIGEST_LENGTH = 16;
const LISTED_SETTINGS = 10;

async function read(
  git: IGitProcessPort,
  cwd: string,
  signal: AbortSignal,
  ...args: string[]
): Promise<string> {
  const outcome = await git.run([...RUN_NOTHING, ...args], { cwd, signal });
  const failure = gitFailureMessage(args[0] ?? '', outcome);
  if (failure !== undefined || outcome.kind !== 'exited') throw new Error(failure);
  return outcome.stdout;
}

/** Every setting in force at `cwd`, whichever file it comes from. */
async function settingsAt(
  git: IGitProcessPort,
  cwd: string,
  signal: AbortSignal,
): Promise<TRepositorySettings> {
  const digests = new Map<string, ReturnType<typeof createHash>>();
  for (const entry of (await read(git, cwd, signal, 'config', '--list', '-z')).split('\0')) {
    if (entry === '') continue;
    const [key = ''] = entry.split('\n', 1);
    if (HARMLESS.test(key)) continue;
    const name = key.replace(CREDENTIAL_IN_ADDRESS, '//…@');
    const digest = digests.get(name) ?? createHash('sha256');
    digests.set(name, digest.update(entry).update('\0'));
  }
  return Object.fromEntries(
    [...digests].map(([name, digest]) => [name, digest.digest('hex').slice(0, DIGEST_LENGTH)]),
  );
}

/** The repositories the index of the one at `root` links to: submodules, and others committed as a link. */
export function linkedRepositories(root: string, stagedListing: string): string[] {
  return stagedListing
    .split('\0')
    .filter((entry) => entry.startsWith(GITLINK_MODE))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1))
    .filter((path) => existsSync(join(root, path, '.git')));
}

const inside = (path: string, inner: string): string => (path === '' ? inner : `${path}/${inner}`);
const named = (path: string, setting: string): string =>
  path === '' ? setting : `${path}: ${setting}`;

/** The settings of all the repositories read, under one name each. */
export function allSettings({ found }: ISettingsReading): TRepositorySettings {
  const outer = found.get('') ?? {};
  return Object.fromEntries(
    [...found].flatMap(([path, settings]) =>
      Object.entries(settings)
        // Most of what an inner repository has it shares with the outer one.
        .filter(([setting, digest]) => path === '' || outer[setting] !== digest)
        .map(([setting, digest]) => [named(path, setting), digest]),
    ),
  );
}

/**
 * Reads the settings of the repository at `cwd` and of those inside it, and throws when they are not
 * the expected ones. It comes before any other use of git there: git looks into an inner repository
 * by itself, with that one's settings. Outside a repository only the person's own are read.
 */
export async function readRepositorySettings(
  git: IGitProcessPort,
  cwd: string,
  reading: ISettingsReading,
  signal: AbortSignal,
  path = '',
): Promise<void> {
  const { expected, found } = reading;
  found.set(path, await settingsAt(git, cwd, signal));
  if (expected !== undefined) {
    const now = allSettings(reading);
    const changed = [...new Set([...Object.keys(expected), ...Object.keys(now)])]
      .filter((name) => expected[name] !== now[name])
      // What an inner repository had is held against it once that one is read.
      .filter(
        (name) => name in now || found.has(name.slice(0, Math.max(0, name.lastIndexOf(': ')))),
      )
      .sort();
    if (changed.length > 0) {
      const more = changed.length - LISTED_SETTINGS;
      throw new Error(
        "The repository's git settings changed since the goal started: " +
          `${changed.slice(0, LISTED_SETTINGS).join(', ')}${more > 0 ? ` and ${more} more` : ''}. ` +
          'git can run a program or go elsewhere through them, so nothing is verified or published ' +
          'until they are as they were. If you changed them yourself, start a new session.',
      );
    }
  }
  // A setting can also make reading fetch, so git answers nothing else before this point.
  let root: string;
  try {
    root = (await read(git, cwd, signal, 'rev-parse', '--show-toplevel')).replace(/\r?\n$/, '');
  } catch (error) {
    if (isNotAGitRepositoryFailure(String(error))) return;
    throw error;
  }
  for (const inner of linkedRepositories(
    root,
    await read(git, root, signal, 'ls-files', '--stage', '-z'),
  )) {
    await readRepositorySettings(git, join(root, inner), reading, signal, inside(path, inner));
  }
}
