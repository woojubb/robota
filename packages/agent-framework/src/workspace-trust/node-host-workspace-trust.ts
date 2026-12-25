import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

import {
  tightenExistingFile,
  withChildSession,
  writeOwnerOnlyFile,
} from '@robota-sdk/agent-core/node';

import { canonicalRealPath } from './canonical-real-path.js';
import { createNodeWorkspaceProjectFiles } from './node-project-files.js';
import { WorkspaceTrustService } from './workspace-trust-service.js';

import type {
  IWorkspaceTrustGrant,
  IWorkspaceIdentity,
  IWorkspaceIdentityResolver,
  IWorkspaceTrustStore,
  IWorkspaceTrustStoreSnapshot,
  TWorkspaceProjectStateDirectories,
} from './types.js';

const TRUST_STORE_VERSION = 1;
const HEX_RADIX = 16;
const TRUST_STATES = new Set<IWorkspaceTrustStoreSnapshot['state']>(['trusted', 'revoked']);

type TJsonValue =
  null | boolean | number | string | TJsonValue[] | { readonly [key: string]: TJsonValue };

interface IPersistedGrant {
  readonly repositoryKey: string;
  readonly worktreeRoot: string;
  readonly state: 'trusted' | 'revoked';
  readonly generation: number;
  readonly grantedAt?: string;
}

interface IPersistedTrustStore {
  readonly version: 1;
  readonly grants: IPersistedGrant[];
}

/**
 * The worktree root and the common directory of the repository around `cwd`, as git prints them. One git
 * answers both: a session asks for its workspace's identity about a hundred times while it starts. A
 * console window is never opened for it, which a process without a console, such as a background session
 * on Windows, would otherwise do each time.
 */
function askGit(cwd: string, environment?: NodeJS.ProcessEnv): readonly [string, string] {
  try {
    // The trust check runs before trust exists, on a repository's own configuration: in secure mode
    // git gets its own session.
    const printed = execFileSync(
      'git',
      ['rev-parse', '--show-toplevel', '--git-common-dir'],
      withChildSession({
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        ...(environment === undefined ? {} : { env: environment }),
      }),
    );
    const [worktreeRoot, commonDir, ...more] = printed.replace(/\n$/u, '').split('\n');
    // A line break inside a path would leave open where the first one ends.
    if (!worktreeRoot || !commonDir || more.length > 0) throw new Error('git named no two paths');
    return [worktreeRoot, commonDir];
  } catch (error) {
    throw new Error(`Git workspace identity is unavailable for ${cwd}`, { cause: error });
  }
}

function canonicalPath(value: string): string {
  try {
    return canonicalRealPath(value);
  } catch (error) {
    throw new Error(`Git workspace identity is unavailable for ${value}`, { cause: error });
  }
}

function identityKey(identity: Pick<IWorkspaceIdentity, 'repositoryKey' | 'worktreeRoot'>): string {
  return `${identity.repositoryKey}\0${identity.worktreeRoot}`;
}

function isJsonRecord(value: TJsonValue): value is { readonly [key: string]: TJsonValue } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isTrustState(value: TJsonValue): value is IPersistedGrant['state'] {
  return typeof value === 'string' && TRUST_STATES.has(value as IPersistedGrant['state']);
}

function isPositiveGeneration(value: TJsonValue): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function parsePersistedGrant(value: TJsonValue, filePath: string): IPersistedGrant {
  if (!isJsonRecord(value)) {
    throw new Error(`workspace trust store is corrupt: ${filePath}`);
  }
  const { repositoryKey, worktreeRoot, state, generation, grantedAt } = value;
  if (
    typeof repositoryKey !== 'string' ||
    typeof worktreeRoot !== 'string' ||
    !isTrustState(state) ||
    !isPositiveGeneration(generation) ||
    (grantedAt !== undefined && typeof grantedAt !== 'string')
  ) {
    throw new Error(`workspace trust store has an invalid grant: ${filePath}`);
  }
  return {
    repositoryKey,
    worktreeRoot,
    state,
    generation,
    ...(grantedAt === undefined ? {} : { grantedAt }),
  };
}

function assertPersistedStore(value: TJsonValue, filePath: string): IPersistedTrustStore {
  if (!isJsonRecord(value)) throw new Error(`workspace trust store is corrupt: ${filePath}`);
  const grantsValue = value.grants;
  if (value.version !== TRUST_STORE_VERSION || !Array.isArray(grantsValue)) {
    throw new Error(`workspace trust store has an unexpected shape: ${filePath}`);
  }
  const grants = grantsValue.map((grant) => parsePersistedGrant(grant, filePath));
  const keys = grants.map((grant) => identityKey(grant));
  if (new Set(keys).size !== keys.length) {
    throw new Error(`workspace trust store has duplicate grant: ${filePath}`);
  }
  return { version: TRUST_STORE_VERSION, grants };
}

function snapshotFor(grant: IPersistedGrant | undefined): IWorkspaceTrustStoreSnapshot {
  if (grant === undefined) return { state: 'untrusted', generation: 0 };
  return {
    state: grant.state,
    generation: grant.generation,
    ...(grant.grantedAt === undefined ? {} : { grantedAt: grant.grantedAt }),
  };
}

function expectedGenerationError(expected: number, actual: number): Error {
  return new Error(
    `workspace trust grant changed concurrently (expected generation ${expected}, current ${actual})`,
  );
}

/** The parts of a `stat` the repository key reads. */
export interface IRepositoryKeyStat {
  readonly ino: bigint;
  readonly birthtimeNs: bigint;
  readonly ctimeNs: bigint;
}

/** What the repository key reads from the host's file system. */
export interface IRepositoryKeySource {
  stat(path: string): IRepositoryKeyStat;
  /** See {@link recordsBirthTimes}. */
  readonly recordsBirthTimes: boolean;
}

/**
 * Whether a positive birth time from this process's `stat` is always one the file system recorded.
 *
 * macOS and Windows report zero, or a time before 1970, where a file system keeps none, and so does
 * Linux through statx. Where statx is refused (an old sandbox), libuv puts the change time in its place,
 * for every file: procfs keeps no birth time, so one reported for it gives that away. The answer is a
 * fact of the running process and not of a directory, whose own times say nothing while they are equal.
 */
export function recordsBirthTimes(
  platform: NodeJS.Platform,
  stat: (path: string) => Pick<IRepositoryKeyStat, 'birthtimeNs'>,
): boolean {
  if (platform === 'darwin' || platform === 'win32') return true;
  if (platform !== 'linux') return false;
  try {
    return stat('/proc/self').birthtimeNs <= 0n;
  } catch {
    // allow-fallback: without procfs the substitute cannot be told; the key then asks for the proof below
    return false;
  }
}

/**
 * A grant must survive what happens to a repository in normal use and must not pass to a repository
 * recreated at the same path. Git never recreates its common dir, so that directory's inode and birth
 * time hold across config writes (`push -u`, branch renames, `remote add` replace `config` itself) and
 * across the volume renumbering that changes `dev` on macOS; a repository recreated there is a new
 * directory with a new birth time. The key has to keep one form for the life of the directory, or a
 * grant is dropped when the form changes: a positive birth time counts whenever this process reports
 * only recorded ones, also while the directory has not changed since it was made. In a process that may
 * report the change time in its place, one counts only when it is earlier than the last change.
 *
 * Without a birth time the key falls back to the `config` file, which a recreated repository also
 * replaces: as safe, but it drops the grant whenever git rewrites that file. On FAT/exFAT a `.git`
 * recreated within seconds can repeat both inode and creation time (Windows tunnelling); NTFS file
 * references do not repeat.
 */
export function repositoryKey(commonDir: string, source: IRepositoryKeySource): string {
  const common = source.stat(commonDir);
  const born = common.birthtimeNs;
  if (born > 0n && (source.recordsBirthTimes || born < common.ctimeNs)) {
    return [
      'git',
      'born',
      common.ino.toString(HEX_RADIX),
      born.toString(HEX_RADIX),
      commonDir,
    ].join(':');
  }
  const config = source.stat(join(commonDir, 'config'));
  return [
    'git',
    common.ino.toString(HEX_RADIX),
    config.ino.toString(HEX_RADIX),
    config.ctimeNs.toString(HEX_RADIX),
    commonDir,
  ].join(':');
}

function createHostKeySource(): IRepositoryKeySource {
  const stat = (path: string): IRepositoryKeyStat => statSync(path, { bigint: true });
  return { stat, recordsBirthTimes: recordsBirthTimes(process.platform, stat) };
}

/** Resolve a Git worktree to a replacement-safe host identity. */
export function createNodeWorkspaceIdentityResolver(
  environment?: NodeJS.ProcessEnv,
  keySource: IRepositoryKeySource = createHostKeySource(),
): IWorkspaceIdentityResolver {
  return Object.freeze({
    resolve(cwd: string): IWorkspaceIdentity {
      const canonicalCwd = canonicalPath(resolve(cwd));
      // Keep Git's original cwd: relative GIT_DIR and GIT_WORK_TREE are interpreted from there.
      const [topLevel, commonDirValue] = askGit(canonicalCwd, environment);
      const worktreeRoot = canonicalPath(topLevel);
      const commonDir = canonicalPath(
        isAbsolute(commonDirValue) ? commonDirValue : join(canonicalCwd, commonDirValue),
      );
      return Object.freeze({
        repositoryKey: repositoryKey(commonDir, keySource),
        displayPath: worktreeRoot,
        worktreeRoot,
      });
    },
  });
}

function readPersistedTrustStore(filePath: string, tighten: boolean): IPersistedTrustStore {
  if (!existsSync(filePath)) return { version: TRUST_STORE_VERSION, grants: [] };
  try {
    if (tighten) tightenExistingFile(filePath);
    const raw = readFileSync(filePath, 'utf8');
    return assertPersistedStore(JSON.parse(raw) as TJsonValue, filePath);
  } catch (error) {
    if (error instanceof Error && /workspace trust store/.test(error.message)) throw error;
    throw new Error(`workspace trust store is corrupt: ${filePath}`, { cause: error });
  }
}

function writePersistedTrustStore(filePath: string, store: IPersistedTrustStore): void {
  writeOwnerOnlyFile(filePath, `${JSON.stringify(store, null, 2)}\n`);
}

/** How a Node trust store reads its file. */
export interface INodeWorkspaceTrustStoreOptions {
  /**
   * `false` reads the file as it is, never narrowing a mode an older version left wide, for a caller
   * that promises to change nothing on disk (a dry run); grants and revocations still write it
   * owner-only. Defaults to `true`.
   */
  readonly tightenOnRead?: boolean;
}

/** Create the owner-only, replacement-safe persistent grant store used by the Node host. */
export function createNodeWorkspaceTrustStore(
  filePath: string,
  options: INodeWorkspaceTrustStoreOptions = {},
): IWorkspaceTrustStore {
  const readStore = (): IPersistedTrustStore =>
    readPersistedTrustStore(filePath, options.tightenOnRead !== false);
  const writeStore = (store: IPersistedTrustStore): void =>
    writePersistedTrustStore(filePath, store);

  const findGrant = (
    store: IPersistedTrustStore,
    identity: IWorkspaceIdentity,
  ): IPersistedGrant | undefined =>
    store.grants.find((grant) => identityKey(grant) === identityKey(identity));

  const update = async (
    identity: IWorkspaceIdentity,
    expectedGeneration: number,
    state: IPersistedGrant['state'],
  ): Promise<IWorkspaceTrustStoreSnapshot> => {
    const store = readStore();
    const current = findGrant(store, identity);
    const actualGeneration = current?.generation ?? 0;
    if (actualGeneration !== expectedGeneration) {
      throw expectedGenerationError(expectedGeneration, actualGeneration);
    }
    const next: IPersistedGrant = {
      repositoryKey: identity.repositoryKey,
      worktreeRoot: identity.worktreeRoot,
      state,
      generation: actualGeneration + 1,
      ...(state === 'trusted' ? { grantedAt: new Date().toISOString() } : {}),
    };
    // One worktree root holds one repository at a time: a trusted record there under another key is
    // left from an earlier key or a replaced repository, and would make that root look like two
    // trusted repositories. It is retired, not deleted: a generation only ever rises, so a repository
    // that comes back to this root never regains a generation an approval was recorded against.
    const grants = store.grants
      .filter((grant) => identityKey(grant) !== identityKey(identity))
      .map((grant) =>
        grant.worktreeRoot === identity.worktreeRoot && grant.state === 'trusted'
          ? {
              repositoryKey: grant.repositoryKey,
              worktreeRoot: grant.worktreeRoot,
              state: 'revoked' as const,
              generation: grant.generation + 1,
            }
          : grant,
      );
    grants.push(next);
    writeStore({ version: TRUST_STORE_VERSION, grants });
    return snapshotFor(next);
  };

  return Object.freeze({
    async inspect(identity: IWorkspaceIdentity): Promise<IWorkspaceTrustStoreSnapshot> {
      return snapshotFor(findGrant(readStore(), identity));
    },
    async listGrants(): Promise<readonly IWorkspaceTrustGrant[]> {
      // `readStore` validates every record and throws on a corrupt file, so a caller never sees a
      // partial list it could mistake for a complete one.
      return readStore().grants.map((grant) => Object.freeze({ ...grant }));
    },
    grant(identity: IWorkspaceIdentity, expectedGeneration: number) {
      return update(identity, expectedGeneration, 'trusted');
    },
    revoke(identity: IWorkspaceIdentity, expectedGeneration: number) {
      return update(identity, expectedGeneration, 'revoked');
    },
  });
}

/**
 * Compose the Node resolver, caller-selected persistent store, Node project file operations and
 * authority service. This is how a Node host builds a trusted session; a host without a trust
 * service passes `createRestrictedWorkspaceProjectAccess` instead.
 */
export function createNodeWorkspaceTrustService(
  filePath: string,
  projectStateDirectories?: TWorkspaceProjectStateDirectories,
  gitEnvironment?: NodeJS.ProcessEnv,
): WorkspaceTrustService {
  return new WorkspaceTrustService({
    identityResolver: createNodeWorkspaceIdentityResolver(gitEnvironment),
    store: createNodeWorkspaceTrustStore(filePath),
    projectFiles: createNodeWorkspaceProjectFiles(),
    ...(projectStateDirectories === undefined ? {} : { projectStateDirectories }),
  });
}
