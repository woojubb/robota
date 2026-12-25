/**
 * Which product processes are using this state root's conversation stores right now, and whether a
 * `secure migrate` is running over them.
 *
 * Nothing else ties a store to a live process: the supervised registry covers daemons only. So each
 * side marks itself under `<userRoot>/presence/`, in a folder it owns through a marker it keeps
 * locked (`@robota-sdk/agent-os/node-lock`): the folder is removed when its process ends, and one a
 * killed process left is nobody's from that moment and is swept by the next start:
 *
 * - a process that builds a conversation store creates its presence the first time it does, then
 *   looks for a running migration and, finding one — or a marker whose owner it cannot check —
 *   refuses to open stores. A compaction's marker is not one: a compaction holds no store, since
 *   terminals append to the history by path and it catches up what they append;
 * - a migration (or a compaction) writes its own marker first, then looks at every other presence
 *   and marker, and refuses outright at any other marker it does not know to be gone.
 *
 * Whichever comes second sees the first, so at least one side always refuses, and two migrations or
 * compactions both do. A presence holds metadata only — its owner's marker and the process's mode —
 * never a prompt, an argument or a path. A folder that never got its owner's marker is a crash's
 * once the moment of its creation is past, since creating one publishes the marker at once; it counts
 * as gone.
 *
 * What it cannot see: a process of a build that records no presence, and one whose presence could not
 * be created (it says so on stderr and keeps working). A same-user program can plant or remove these
 * directories like any other file of this account: presence keeps cooperating processes apart; it is
 * never a trust anchor.
 */
import { lstatSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { removeDirectoryOnProcessExit, writeOwnerOnlyFile } from '@robota-sdk/agent-core/node';
import { readProductConversationMode } from '@robota-sdk/agent-local-host';
import {
  PROCESS_OWNER_RECORD_NAME,
  createProcessScopedDirectory,
  inspectProcessScopedDirectories,
  sweepStaleProcessScopedDirectories,
  type IProcessScopedDirectory,
  type IProcessScopedDirectoryEntry,
} from '@robota-sdk/agent-os/node-lock';

import { writeErrorText } from '../terminal-output/for-person.js';

import type { ICliRuntimeContext } from './runtime-context.js';

const PROCESS_PREFIX = 'process-';
const MIGRATION_PREFIX = 'migration-';
const MODE_FILE = 'mode';
const MAX_MODE_BYTES = 64;
const UNRECORDED_MODE = 'mode not recorded';
/**
 * How long a presence or marker folder may stand without its owner's marker: creating one publishes
 * the marker at once, so one still without it after this is a crash's. Generous, since the folder's
 * time is the filesystem's clock and now is this process's.
 */
const OWNER_MARKER_WINDOW_MS = 60_000;

/** What a marker's process runs: a migration, or a compaction of the prompt history alone. */
export type TProductMigrationMode = 'secure migrate' | 'secure compact';

const COMPACTION_MODE: TProductMigrationMode = 'secure compact';
const MIGRATION_MODES: ReadonlySet<string> = new Set<TProductMigrationMode>([
  'secure migrate',
  COMPACTION_MODE,
]);
/** What an older marker, which recorded no mode, ran. */
const DEFAULT_MIGRATION_MODE: TProductMigrationMode = 'secure migrate';

/** How a process that builds conversation stores was started, as its presence names it. */
export type TProductProcessMode =
  'interactive' | 'print' | 'serve' | 'acp' | 'mcp serve' | 'subagent' | 'command';

const MODES: ReadonlySet<string> = new Set<TProductProcessMode>([
  'interactive',
  'print',
  'serve',
  'acp',
  'mcp serve',
  'subagent',
  'command',
]);

/** The fixed refusal of a store construction while a migration runs. */
export const MIGRATION_RUNNING_MESSAGE = 'A migration is running; try again when it finishes.';

/**
 * A store construction refused because a migration of this state root is running — or may be: its
 * marker's owner cannot be checked from here (its lock is kept on another machine or mount, or the
 * folder holds no readable marker), and a migration that may be running is treated as one that is.
 */
export class ProductMigrationRunningError extends Error {
  constructor(unchecked?: string) {
    super(
      unchecked === undefined
        ? MIGRATION_RUNNING_MESSAGE
        : `A migration may be running: its marker ${unchecked} cannot be checked from here. Try again when it finishes, or remove that directory if you are sure none is running.`,
    );
    this.name = 'ProductMigrationRunningError';
  }
}

/** Why an entry's owner could be shown neither alive nor gone. */
export type TPresenceUnknownReason =
  /**
   * Nobody holds its marker's lock here, and the marker names a kernel or a filesystem whose locks
   * this process cannot see: another machine, or this one reached through another mount.
   */
  | 'lock-elsewhere'
  /** It holds no readable marker: a folder being created, or a damaged or older record. */
  | 'no-owner-record';

/** Another process's presence or migration marker, as found. */
export interface IPresenceEntry {
  readonly kind: 'process' | 'migration';
  /** The pid its marker names, for messages only; absent when the marker cannot be read. */
  readonly pid?: number;
  readonly mode: string;
  /** `gone` entries are never returned: they are swept, or left out of a read-only listing. */
  readonly liveness: 'alive' | 'unknown';
  /** Set for an `unknown` entry. */
  readonly unknownBecause?: TPresenceUnknownReason;
  /** The host name its marker names, when it says so. */
  readonly ownerHostname?: string;
  readonly path: string;
}

interface IRuntimePresence {
  mode: TProductProcessMode;
  /** This process's presence folder, once created, and what cancels its removal at exit. */
  held:
    { readonly folder: IProcessScopedDirectory; readonly cancelRemoval: () => void } | undefined;
  /** Creating the presence failed once; it is not attempted again for this runtime. */
  failed: boolean;
}

const runtimePresences = new WeakMap<ICliRuntimeContext, IRuntimePresence>();

function presenceOf(runtime: ICliRuntimeContext): IRuntimePresence {
  let presence = runtimePresences.get(runtime);
  if (presence === undefined) {
    presence = { mode: 'command', held: undefined, failed: false };
    runtimePresences.set(runtime, presence);
  }
  return presence;
}

/**
 * Whether a folder never got the marker its creation publishes at once, and that moment is long
 * past: a crash's, gone like a folder whose owner provably is. There is no lock to ask here.
 */
function leftWithoutMarker(entry: IProcessScopedDirectoryEntry): boolean {
  if (entry.holder.owner !== undefined || entry.holder.liveness !== 'unknown') return false;
  try {
    const marker = join(entry.path, PROCESS_OWNER_RECORD_NAME);
    if (lstatSync(marker, { throwIfNoEntry: false }) !== undefined) return false;
    return Date.now() - lstatSync(entry.path).mtimeMs > OWNER_MARKER_WINDOW_MS;
  } catch (error) {
    // allow-fallback: one removed meanwhile is gone; one that cannot be looked at is kept, as unknown.
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

function writeMode(directory: string, mode: TProductProcessMode | TProductMigrationMode): void {
  try {
    writeOwnerOnlyFile(join(directory, MODE_FILE), mode);
  } catch {
    // allow-fallback: the presence still names its process; only the mode is then not recorded.
  }
}

function readMode(directory: string, known: ReadonlySet<string>, otherwise: string): string {
  try {
    const path = join(directory, MODE_FILE);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > MAX_MODE_BYTES) return otherwise;
    const mode = readFileSync(path, 'utf8');
    return known.has(mode) ? mode : otherwise;
  } catch {
    // allow-fallback: a presence made a moment ago may not have written its mode yet.
    return otherwise;
  }
}

function createFolder(
  runtime: ICliRuntimeContext,
  prefix: string,
): { readonly folder: IProcessScopedDirectory; readonly cancelRemoval: () => void } {
  const folder = createProcessScopedDirectory(runtime.layout.userPaths.presence, prefix);
  // A hangup or interrupt ends the process without reaching the code that removes the folder.
  return { folder, cancelRemoval: removeDirectoryOnProcessExit(folder.path) };
}

function removeFolder(held: {
  readonly folder: IProcessScopedDirectory;
  readonly cancelRemoval: () => void;
}): void {
  held.cancelRemoval();
  held.folder.remove();
}

/**
 * The folders under `prefix` that are another process's and not known to be gone. With `sweep`, those
 * of owners that are gone, and those a crash left without a marker, are removed on the way; one that
 * cannot be removed now is retried by the next sweep.
 */
function standing(
  runtime: ICliRuntimeContext,
  prefix: string,
  sweep: boolean,
): readonly IProcessScopedDirectoryEntry[] {
  const parent = runtime.layout.userPaths.presence;
  const found = inspectProcessScopedDirectories(parent, prefix);
  if (sweep && found.some((entry) => entry.holder.liveness === 'gone')) {
    sweepStaleProcessScopedDirectories(parent, prefix);
  }
  return found.filter((entry) => {
    if (entry.holder.self || entry.holder.liveness === 'gone') return false;
    if (!leftWithoutMarker(entry)) return true;
    if (sweep) rmSync(entry.path, { recursive: true, force: true });
    return false;
  });
}

function entriesOf(
  runtime: ICliRuntimeContext,
  prefix: string,
  kind: IPresenceEntry['kind'],
  sweep: boolean,
): IPresenceEntry[] {
  return standing(runtime, prefix, sweep).map(({ path, holder }): IPresenceEntry => {
    const { owner } = holder;
    return {
      kind,
      ...(owner === undefined ? {} : { pid: owner.pid }),
      mode:
        kind === 'migration'
          ? readMode(path, MIGRATION_MODES, DEFAULT_MIGRATION_MODE)
          : readMode(path, MODES, UNRECORDED_MODE),
      liveness: holder.liveness === 'alive' ? 'alive' : 'unknown',
      ...(holder.liveness === 'alive'
        ? {}
        : { unknownBecause: owner === undefined ? 'no-owner-record' : 'lock-elsewhere' }),
      ...(owner?.hostname === undefined ? {} : { ownerHostname: owner.hostname }),
      path,
    };
  });
}

/**
 * Every presence and migration marker under `runtime`'s state root other than this process's own,
 * each alive or unknown. With `sweep`, the folders of owners that are gone are removed on the way;
 * without it nothing is written.
 */
export function listProductPresence(
  runtime: ICliRuntimeContext,
  options: { readonly sweep: boolean },
): readonly IPresenceEntry[] {
  return [
    ...entriesOf(runtime, PROCESS_PREFIX, 'process', options.sweep),
    ...entriesOf(runtime, MIGRATION_PREFIX, 'migration', options.sweep),
  ];
}

/**
 * A migration marker that is alive or cannot be checked, alive ones first; `undefined` when none. A
 * compaction's marker is passed over; one that names no mode counts as a migration's.
 */
function runningMigration(runtime: ICliRuntimeContext): IPresenceEntry | undefined {
  const markers = entriesOf(runtime, MIGRATION_PREFIX, 'migration', false).filter(
    (entry) => entry.mode !== COMPACTION_MODE,
  );
  return markers.find((entry) => entry.liveness === 'alive') ?? markers[0];
}

/**
 * Removes, as a starting process does for its other scratch, the presences and migration markers
 * whose owner is gone, and those a crash left without a marker; never one alive or unknown. Best
 * effort: one that cannot be removed is left for the next start.
 */
export function sweepGoneProductPresence(runtime: ICliRuntimeContext): void {
  for (const prefix of [PROCESS_PREFIX, MIGRATION_PREFIX]) {
    try {
      standing(runtime, prefix, true);
    } catch {
      // allow-fallback: what cannot be swept now is retried by the next start.
    }
  }
}

/**
 * Says how this process was started, for its presence to name: recorded at once where the presence
 * already exists (a store may have been built before the mode was known), and at its creation
 * otherwise. A process that never says is a `command`.
 */
export function declareProductProcessMode(
  runtime: ICliRuntimeContext,
  mode: TProductProcessMode,
): void {
  const presence = presenceOf(runtime);
  presence.mode = mode;
  if (presence.held !== undefined) writeMode(presence.held.folder.path, mode);
}

export interface IEnterProductStoresOptions {
  /** Where a presence that could not be created is reported; defaults to this process's stderr. */
  readonly stderr?: (text: string) => void;
}

/**
 * What every conversation store construction does first. The first call for `runtime` creates this
 * process's presence and then refuses — {@link ProductMigrationRunningError}, with the presence
 * removed again — while a migration is running; once it has passed, a running migration has seen
 * this presence and refuses itself, so later constructions need not look again. A presence that
 * cannot be created is reported on stderr once and no store opens: a migration could otherwise
 * miss this writer. The mode is checked again after admission so a stale invocation cannot open
 * stores in an artifact layout selected before a mode transition.
 */
export function enterProductStores(
  runtime: ICliRuntimeContext,
  options: IEnterProductStoresOptions = {},
): void {
  const presence = presenceOf(runtime);
  if (presence.held !== undefined) return;
  if (!presence.failed) {
    try {
      presence.held = createFolder(runtime, PROCESS_PREFIX);
      writeMode(presence.held.folder.path, presence.mode);
    } catch (error) {
      presence.failed = true;
      const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
      (options.stderr ?? writeErrorText)(
        `Could not mark this process in ${runtime.layout.userPaths.presence} (${code}): a migration ` +
          'of the stored conversations started while it runs would not see it. No conversation store was opened.\n',
      );
    }
  }
  if (presence.failed) {
    throw new Error(
      'Could not mark this process for conversation storage; no conversation store was opened.',
    );
  }
  const leave = (): void => {
    if (presence.held === undefined) return;
    removeFolder(presence.held);
    presence.held = undefined;
  };
  let migration: IPresenceEntry | undefined;
  try {
    migration = runningMigration(runtime);
    if (migration === undefined) {
      if (readProductConversationMode(runtime.layout.userRoot) === runtime.conversationMode) return;
      throw new Error('The conversation mode changed before a store opened; restart this command.');
    }
  } catch (error) {
    leave();
    throw error;
  }
  leave();
  throw new ProductMigrationRunningError(
    migration.liveness === 'alive' ? undefined : migration.path,
  );
}

/** A running migration's marker. */
export interface IProductMigrationMarker {
  readonly directory: string;
  /**
   * When the marker was written, in milliseconds by the clock of the filesystem it is on: what a
   * migration judges a leftover temp file's age against.
   */
  readonly writtenAt: number;
  /** Every other presence and marker now, alive or unknown; the folders of gone owners are swept. */
  others(): readonly IPresenceEntry[];
  /** Removes the marker. Idempotent. */
  release(): void;
}

export interface IWriteProductMigrationMarkerOptions {
  /** What the marker's process runs; a migration by default. */
  readonly mode?: TProductMigrationMode;
}

/**
 * Writes this process's migration marker, naming what it runs, before it looks at anything else, so
 * a process that builds a store from now on refuses; then {@link IProductMigrationMarker.others}
 * says whether any other process was already there.
 */
export function writeProductMigrationMarker(
  runtime: ICliRuntimeContext,
  options: IWriteProductMigrationMarkerOptions = {},
): IProductMigrationMarker {
  const held = createFolder(runtime, MIGRATION_PREFIX);
  const directory = held.folder.path;
  writeMode(directory, options.mode ?? DEFAULT_MIGRATION_MODE);
  let writtenAt: number;
  try {
    writtenAt = lstatSync(directory).mtimeMs;
  } catch (error) {
    removeFolder(held);
    throw error;
  }
  let released = false;
  return {
    directory,
    writtenAt,
    others: () => listProductPresence(runtime, { sweep: true }),
    release: () => {
      if (released) return;
      released = true;
      removeFolder(held);
    },
  };
}
