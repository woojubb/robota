/**
 * The one module in the product that builds a conversation store — a session store, the prompt
 * history, the tool-result spill, the edit checkpoints — and so the one place that decides how they
 * seal: a store a later process reads states the answer of {@link resolveProductSessionSealing}, and
 * one only this process reads back states {@link resolveProductTransientSealing}, so the
 * composition's stores and every command's own store agree. Only this file knows that decision, so
 * the lint rule in the repository's ESLint config refuses a value import of any store constructor in
 * the product packages outside it: a store built elsewhere could write plaintext beside sealed files.
 *
 * Being the one construction point also makes it where a process marks that it uses the stores
 * (`process-presence.ts`): every factory here enters the stores first, so a process that builds none
 * never pays for it, and none is built while a migration of the state root runs.
 */
import { dirname } from 'node:path';

import { ArtifactLockedError } from '@robota-sdk/agent-core';
import { removeDirectoryOnProcessExit } from '@robota-sdk/agent-core/node';
import {
  createWorkspaceProjectMutation,
  getWorkspaceProjectStateStorage,
} from '@robota-sdk/agent-framework';
import {
  EditCheckpointStore,
  createDirectoryEditCheckpointState,
  createNodeToolResultSpillStore,
  createProjectSessionStore,
  createUserPromptHistoryFile,
  createUserSessionStore,
  removeSubagentLogs,
} from '@robota-sdk/agent-framework/node';
import { createProcessScopedDirectory } from '@robota-sdk/agent-os/node-lock';
import {
  NodeExecutionJournalStore,
  compactPromptHistoryFile,
  inspectPromptHistoryFile,
  removeSessionJournals,
} from '@robota-sdk/agent-session/node';

import { KeyHolderArtifactSealer } from '@robota-sdk/agent-local-host';
import {
  EPHEMERAL_CHECKPOINT_DIRECTORY_PREFIX,
  prepareSpillParentDirectory,
} from '../startup/ephemeral-state.js';
import {
  resolveProductKeysLocked,
  resolveProductSessionSealing,
  resolveProductTransientSealing,
} from './session-sealing.js';
import { enterProductStores } from './process-presence.js';
import { userPaths } from './user-paths.js';

import type { ICliRuntimeContext } from './runtime-context.js';
import type { KeyHolder } from '@robota-sdk/agent-local-host';
import type { IArtifactSealer } from '@robota-sdk/agent-core';
import type {
  IEditCheckpointStore,
  IHostToolResultSpillStore,
  ITrustedWorkspaceProjectAccess,
} from '@robota-sdk/agent-framework';
import type { IEditCheckpointStateStorage } from '@robota-sdk/agent-framework/node';
import type { IExecutionJournalStore } from '@robota-sdk/agent-session';
import type {
  IInteractiveSessionStore,
  IPromptHistorySource,
  IPromptHistoryWriter,
} from '@robota-sdk/agent-interface/session';
import type {
  ICompactPromptHistoryOptions,
  TPromptHistoryCompaction,
  TPromptHistoryInspection,
} from '@robota-sdk/agent-session/node';

/**
 * The command a `has_writer` refusal names for a writer marker whose process is not running: the
 * user's own `session release`, which looks in both stores' claims.
 */
export function productSessionReleaseCommand(
  runtime: ICliRuntimeContext,
): (sessionId: string) => string {
  return (sessionId) => `${runtime.config.identity.cliName} session release ${sessionId} --force`;
}

/** The user's own session store, shared by every workspace that keeps its sessions there. */
export function createProductUserSessionStore(
  runtime: ICliRuntimeContext,
): IInteractiveSessionStore {
  const sealing = resolveProductSessionSealing(runtime);
  enterProductStores(runtime);
  return createUserSessionStore(runtime.layout.userPaths.sessions, {
    sealing,
    releaseCommand: productSessionReleaseCommand(runtime),
  });
}

/**
 * A trusted workspace's own session store, with its replay logs. Deleting a session removes
 * everything it left: its checkpoints (the same grant's facet) and the subagent logs this process
 * writes under the run's log root (`secure-v1` inside it in secure mode, as the workers are given).
 * The product writes no project session log through a sink of its own, so there is none to tell.
 */
export function createProductProjectSessionStore(
  authority: ITrustedWorkspaceProjectAccess['authority'],
  runtime: ICliRuntimeContext,
): IInteractiveSessionStore {
  const sealing = resolveProductSessionSealing(runtime);
  enterProductStores(runtime);
  const subagentLogsRoot = runtime.layout.subagentLogsRoot;
  const journalsRoot = runtime.layout.userPaths.sessions;
  return createProjectSessionStore(
    getWorkspaceProjectStateStorage(authority, 'sessions'),
    getWorkspaceProjectStateStorage(authority, 'session-logs'),
    {
      sealing,
      releaseCommand: productSessionReleaseCommand(runtime),
      deletion: {
        checkpoints: getWorkspaceProjectStateStorage(authority, 'checkpoints'),
        // What a session leaves in the user's own state rather than in the project: its subagent
        // logs and the journals of its managed turns.
        removeSubagentLogs: (sessionId) => {
          removeSubagentLogs(subagentLogsRoot, sessionId);
          removeSessionJournals(journalsRoot, sessionId);
        },
      },
    },
  );
}

/**
 * The durable execution journal a managed turn is written to and recovered from, kept beside the
 * user's session records whichever store holds the session, so nothing of a managed turn is written
 * under a project. The journal has no sealed format: where the process seals its conversations there
 * is no journal, and a managed turn is refused rather than written in plain text. A journal is
 * conversation-derived, so a run that persists no session gets none either.
 */
export function createProductExecutionJournalStore(
  runtime: ICliRuntimeContext,
  persistsSession: boolean,
): IExecutionJournalStore | undefined {
  const storage = productJournalStorage(runtime, persistsSession);
  if (storage === undefined) return undefined;
  enterProductStores(runtime);
  return new NodeExecutionJournalStore(storage.sessions, {
    sealing: 'plain',
    ownedRoot: dirname(storage.sessions),
  });
}

/** The private directory of one managed connection, and the state root a native sandbox must not read. */
export type TProductConnectionDirectory = (connection: {
  readonly sessionId: string;
  readonly connectionId: string;
}) => { readonly directory: string; readonly stateRoot: string };

/**
 * Where a managed provider keeps what one connection retains across a restart: the directory the
 * journal store gives that connection, inside its session's journal directory so deleting the
 * session removes it, and the product state root. Absent exactly when {@link productJournalStorage}
 * is. The store is built when a connection first asks, as every store here is.
 */
export function productConnectionDirectory(
  runtime: ICliRuntimeContext,
  persistsSession: boolean,
): TProductConnectionDirectory | undefined {
  const storage = productJournalStorage(runtime, persistsSession);
  if (storage === undefined) return undefined;
  let store: NodeExecutionJournalStore | undefined;
  return (connection) => {
    if (store === undefined) {
      enterProductStores(runtime);
      store = new NodeExecutionJournalStore(storage.sessions, {
        sealing: 'plain',
        ownedRoot: dirname(storage.sessions),
      });
    }
    return { directory: store.connectionDirectory(connection), stateRoot: storage.userRoot };
  };
}

/** The user store a managed run keeps its journal and restart checkpoints in. */
export interface IProductJournalStorage {
  readonly userRoot: string;
  readonly sessions: string;
}

/**
 * Where a managed run's journal and restart checkpoint are kept, decided once for the journal store
 * above and for every provider definition that restarts from it: absent unless the run persists its
 * session and the process keeps conversations in plain form.
 */
export function productJournalStorage(
  runtime: ICliRuntimeContext,
  persistsSession: boolean,
): IProductJournalStorage | undefined {
  if (!persistsSession || resolveProductSessionSealing(runtime) !== 'plain') return undefined;
  return { userRoot: runtime.layout.userRoot, sessions: runtime.layout.userPaths.sessions };
}

/** Where a migration sealed session records: the user's own store, or a trusted project's. */
export type TMigratedSessionStore =
  | { readonly kind: 'user'; readonly sessions: string }
  | { readonly kind: 'project'; readonly authority: ITrustedWorkspaceProjectAccess['authority'] };

/** What raising one store's migrated records to the owner's did, record by record. */
export interface IMigratedRecordsAdoption {
  readonly adopted: number;
  /**
   * Not raised: the keys locked before the raise, and the store that would raise them at the next
   * unlock is this call's own, which ends with it.
   */
  readonly locked: number;
  /** Changed after the run sealed them, so left unverified. */
  readonly changed: number;
  /** The ids of records open in another process (their writer marker stands), so not raised. */
  readonly held: readonly string[];
  /** Could not be raised at all, and the name of the first error that stopped one; left unverified. */
  readonly failed: number;
  readonly failure?: string;
}

/**
 * Raises the session records a migration sealed to the owner's, by the digest of exactly the bytes it
 * sealed, once the person said they are theirs (`secure migrate`): through a store that seals with
 * the run's own unlocked sealer, which tags each in place. Built under the migration's marker, so it
 * does not enter the stores as a running product process does. A record open in another process (its
 * writer marker stands) is skipped and named, a record changed since is not raised,
 * one the locked keys could not tag is counted as not raised (nothing here outlives the call to tag
 * it at an unlock), and one whose raise fails does not stop the others. Throws when the store cannot
 * be opened at all.
 */
export function adoptMigratedSessionRecords(
  target: TMigratedSessionStore,
  sealer: IArtifactSealer,
  records: readonly { readonly id: string; readonly digest: string }[],
): IMigratedRecordsAdoption {
  const options = { sealing: { sealer } } as const;
  const store =
    target.kind === 'user'
      ? createUserSessionStore(target.sessions, options)
      : createProjectSessionStore(
          getWorkspaceProjectStateStorage(target.authority, 'sessions'),
          getWorkspaceProjectStateStorage(target.authority, 'session-logs'),
          options,
        );
  const counts = { adopted: 0, locked: 0, changed: 0, failed: 0 };
  const held: string[] = [];
  let failure: string | undefined;
  for (const { id, digest } of records) {
    let result: string;
    try {
      result = store.authorship?.adopt(id, digest) ?? 'changed';
    } catch (error) {
      counts.failed += 1;
      failure ??= error instanceof Error ? error.name : 'unknown';
      continue;
    }
    if (result === 'adopted') counts.adopted += 1;
    else if (result === 'pending') counts.locked += 1;
    else if (result === 'has_writer') held.push(id);
    else counts.changed += 1;
  }
  return failure === undefined ? { ...counts, held } : { ...counts, held, failure };
}

/** The user's prompt history: the Ctrl+R search's source and the interactive session's writer. */
export function createProductPromptHistoryFile(
  runtime: ICliRuntimeContext,
): IPromptHistoryWriter & IPromptHistorySource {
  const sealing = resolveProductSessionSealing(runtime);
  enterProductStores(runtime);
  return createUserPromptHistoryFile(userPaths(runtime).history, {
    sealing,
  });
}

/** The migration marker, rather than process presence, guards this one-off sealed archive import. */
export function createProductArchivePromptHistoryFile(
  path: string,
  sealer: IArtifactSealer,
): IPromptHistoryWriter & IPromptHistorySource {
  return createUserPromptHistoryFile(path, { sealing: { sealer } });
}

/**
 * Where this run spills oversized tool results: a directory of its own in the owner-only state
 * root, never the shared temporary directory.
 */
export function createProductToolResultSpillStore(
  runtime: ICliRuntimeContext,
  options: { readonly onCleanupFailure?: (reason: 'cleanup-failed') => void } = {},
): IHostToolResultSpillStore {
  const sealing = resolveProductTransientSealing(runtime);
  enterProductStores(runtime);
  return createNodeToolResultSpillStore({
    parentDirectory: prepareSpillParentDirectory(runtime),
    sealing,
    ...(options.onCleanupFailure === undefined
      ? {}
      : { onCleanupFailure: options.onCleanupFailure }),
  });
}

/**
 * Builds one session's edit checkpoint store; a factory, since a store holds its session's turn in
 * progress and sessions that run at the same time each need their own. A session that persists keeps
 * its checkpoints in the project's checkpoint directory, sealed as its record is, since resuming it
 * later reads them. A run that persists no session (`ephemeral`) keeps them in one owner-only
 * directory of this process, removed at exit, sealed with the process's own key. Either way, while
 * the keyring holder is locked a person's `/rewind` reads are refused.
 */
export function createProductEditCheckpointStoreFactory(
  authority: ITrustedWorkspaceProjectAccess['authority'],
  runtime: ICliRuntimeContext,
  options: { readonly ephemeral: boolean },
): () => IEditCheckpointStore {
  const sealing = options.ephemeral
    ? resolveProductTransientSealing(runtime)
    : resolveProductSessionSealing(runtime);
  enterProductStores(runtime);
  const ephemeralState = options.ephemeral ? ephemeralCheckpointState(runtime) : undefined;
  return () => {
    const keysLocked = resolveProductKeysLocked(runtime);
    return new EditCheckpointStore({
      authority,
      mutation: createWorkspaceProjectMutation(authority, {
        status: 'approved',
        purpose: 'restore files from an edit checkpoint',
      }),
      // A persisting session's checkpoints stay in the project's own checkpoint directory (no
      // `stateStorage`), sealed as its record is. An ephemeral run's directory was made for this
      // process alone, so it never held a plain checkpoint and one found there was planted.
      ...(ephemeralState === undefined
        ? { sealing }
        : {
            sealing,
            stateStorage: ephemeralState(),
            sealedOnly: true,
          }),
      ...(keysLocked === undefined ? {} : { keysLocked }),
    });
  };
}

/**
 * The one directory every ephemeral store of this process keeps its checkpoints in (stores are keyed
 * by session id, as in the project's directory), made when the first store is, and removed at exit.
 */
function ephemeralCheckpointState(runtime: ICliRuntimeContext): () => IEditCheckpointStateStorage {
  let state: IEditCheckpointStateStorage | undefined;
  return () => {
    if (state === undefined) {
      // Owned for as long as this process runs, through the marker the folder's handle keeps.
      const directory = createProcessScopedDirectory(
        runtime.layout.userPaths.ephemeralCheckpoints,
        EPHEMERAL_CHECKPOINT_DIRECTORY_PREFIX,
      ).path;
      removeDirectoryOnProcessExit(directory);
      state = createDirectoryEditCheckpointState(directory);
    }
    return state;
  };
}

/** Hooks a caller of {@link compactProductPromptHistory} may pass on. */
export type TProductPromptHistoryCompactionOptions = Pick<
  ICompactPromptHistoryOptions,
  'beforeCommit' | 'pause'
>;

/**
 * Compacts the user's prompt history (`compactPromptHistoryFile`) under a sealer made for this one
 * compaction over `holder`, so every line it writes shares one writer epoch, sealed to the key the
 * unlock verified. `holder` must be unlocked: the sealed lines are opened to be rewritten. Not a store
 * construction, so it marks no presence: `secure compact` and a migration each call it from under
 * their own marker, which keeps two compactions from renaming over each other.
 */
export async function compactProductPromptHistory(
  runtime: ICliRuntimeContext,
  holder: KeyHolder,
  options: TProductPromptHistoryCompactionOptions = {},
): Promise<TPromptHistoryCompaction> {
  if (!holder.isUnlocked) throw new ArtifactLockedError();
  const history = userPaths(runtime).history;
  const sealer = new KeyHolderArtifactSealer(holder);
  try {
    return await compactPromptHistoryFile(history, {
      sealer,
      ownedRoot: dirname(history),
      ...options,
    });
  } finally {
    sealer.dispose();
  }
}

/** What {@link compactProductPromptHistory} would find in the user's prompt history; writes nothing. */
export function inspectProductPromptHistory(
  runtime: ICliRuntimeContext,
  holder: KeyHolder,
): TPromptHistoryInspection {
  if (!holder.isUnlocked) throw new ArtifactLockedError();
  const sealer = new KeyHolderArtifactSealer(holder);
  try {
    return inspectPromptHistoryFile(userPaths(runtime).history, { sealer });
  } finally {
    sealer.dispose();
  }
}
