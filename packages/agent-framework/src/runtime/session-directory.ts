/**
 * The sessions a served runtime keeps, one view of them per client.
 *
 * A served runtime keeps several sessions live in a pool. Each client connection binds to it and
 * gets a view of its own: its directory lists the workspace's stored sessions, says which one THIS
 * client is on and which are live, and a switch or a new session moves this client alone. Leaving a
 * session that is working does not stop that work: the pool keeps the session running. A change is
 * refused only where carrying it out would leave something no one can finish — a prompt that only
 * this client could answer — and a refusal says why with a code the client can branch on.
 */

import {
  OWNER_SANDBOX_REVIEW_UNAVAILABLE,
  SessionAuthorshipRefusedError,
  UNVERIFIED_SESSION_QUESTION,
  unacceptableSessionMessage,
  unverifiedSessionNotice,
} from '../interactive/session-authorship-gate.js';
import { resumeRefusal } from '../interactive/interactive-session-restore.js';
import { persistSessionRename } from '../interactive/interactive-session-rename.js';
import {
  listResumableSessionSummaries,
  listResumableSessions,
  listUnreadableSessionsForWorkspace,
  lockedSessionMessage,
  lockedSessionReason,
  resolveReusableEmptySessionId,
} from '../interactive/session-persistence.js';
import {
  SessionChangeRefusal,
  SessionDeleteRefusal,
  claimChangeRefusal,
  claimDeleteRefusal,
} from './session-change-refusal.js';
import { isSessionBusy } from './session-pool.js';
import type { ISessionActivity } from '../interactive/interactive-session-options.js';

import type {
  IInteractiveSession,
  IInteractiveSessionStore,
  ISessionBinder,
  ISessionBinding,
  ISessionDirectory,
  ISessionListing,
  ISessionListingEntry,
  ISessionLoopState,
  TSessionBindingRole,
  TOwnerSessionQuestion,
} from '@robota-sdk/agent-interface/session';

/**
 * The members of a session the directory reads: its id, whether a prompt waits on it, and
 * everything {@link isSessionBusy} needs to tell a session with work in progress (a running
 * turn, a pending prompt, a live background task, an unexpired self-paced loop) from one it may
 * delete. `listSelfPacedLoops` stays optional, exactly as `isSessionBusy` itself takes it, because it
 * is not part of the base session capability set.
 */
export type TServeDirectorySession = Pick<
  IInteractiveSession,
  'getSession' | 'isExecuting' | 'getPendingPrompt' | 'getPendingCount' | 'listBackgroundTasks'
> & {
  /** `needs-input` while a permission or ask prompt waits for an answer. */
  getLocalActivityStatus(): 'working' | 'needs-input' | 'idle' | undefined;
  listSelfPacedLoops?(): readonly ISessionLoopState[];
};

/** A session the pool holds for one client until the client moves onto it or lets it go. */
export interface IServeSessionLease<TSession> {
  readonly session: TSession;
  cancel(): void;
}

/** One client's place in the pool, as the directory uses it. */
export interface IServeSessionPoolBinding<TSession, TSlot extends { readonly current: TSession }> {
  /** The client's session, following this binding's moves only. */
  readonly slot: TSlot;
  moveTo(lease: IServeSessionLease<TSession>): void;
  /** This binding drives, and no other driver is on its session. */
  isLastDriver(): boolean;
  release(): void;
}

/** The pool the directory binds clients to; `SessionPool` from the framework is one. */
export interface IServeSessionPool<TSession, TSlot extends { readonly current: TSession }> {
  bind(role: TSessionBindingRole): IServeSessionPoolBinding<TSession, TSlot>;
  acquire(sessionId?: string): Promise<IServeSessionLease<TSession>>;
  acquireAccepted(
    sessionId: string,
    digest: string,
    signal: AbortSignal,
  ): Promise<IServeSessionLease<TSession>>;
  /** `session` is the live instance itself — the directory reads it to tell "busy" from "idle". */
  listLive(): readonly {
    readonly sessionId: string;
    readonly clients: number;
    readonly session: TSession;
  }[];
  /**
   * Closes the live session `sessionId` nobody is on and nothing runs in, resolving once it let its
   * record go, so the record can be deleted; `false` when it cannot be closed now.
   */
  retire(sessionId: string): Promise<boolean>;
}

/**
 * What a client is told when it deletes the session the runtime started with: the pool never closes
 * it, so waiting for it to close would wait for nothing.
 */
const PRIMARY_SESSION_DELETE_MESSAGE =
  'This is the session this runtime started with. It stays open until the runtime stops; delete it ' +
  'after that.';

/** What the served runtime lends the directory once its host has started. */
export interface IServeSessionDirectoryHost<
  TSession extends TServeDirectorySession,
  TSlot extends { readonly current: TSession } = { readonly current: TSession },
> {
  readonly pool: IServeSessionPool<TSession, TSlot>;
  /** The session the runtime started with; a caller that has no binding is on it. */
  readonly primary: TSession;
  readonly store: IInteractiveSessionStore;
  readonly cwd: string;
  /** Optional unit-wide admission for changes that can mutate session records. */
  readonly sessionActivity?: Pick<ISessionActivity, 'enter'>;
  /** The runtime is shutting down, so no client changes its session any more. */
  isStopping?(): boolean;
  /** The host has sandbox setup that cannot be stopped if an owner decision is withdrawn. */
  ownerReviewHasUncancellableSandbox?: boolean;
}

/**
 * Binds each client connection to the served runtime's sessions. Its own `listSessions` is for a
 * caller that has no binding and reports the primary session as current.
 */
export interface IServeSessionDirectory<
  TSession extends TServeDirectorySession,
  TSlot extends { readonly current: TSession } = { readonly current: TSession },
> extends ISessionBinder<TSlot> {
  attach(host: IServeSessionDirectoryHost<TSession, TSlot>): void;
  listSessions(): ISessionListing;
  bindOwner(role: TSessionBindingRole): IServeOwnerBinding<TSlot>;
}

/** Internal privileged side of a binding. It is never sent to the ordinary session handler. */
export interface IServeOwnerDirectory {
  question(sessionId: string): TOwnerSessionQuestion;
  openAccepted(
    sessionId: string,
    digest: string,
    questionId: string,
    signal: AbortSignal,
  ): Promise<void>;
  invalidate(): void;
}

export interface IServeOwnerBinding<TSlot> extends ISessionBinding<TSlot> {
  readonly ownerDirectory: IServeOwnerDirectory;
}

const STOPPING_MESSAGE = 'This runtime is stopping.';

export function createServeSessionDirectory<
  TSession extends TServeDirectorySession,
  TSlot extends { readonly current: TSession } = { readonly current: TSession },
>(): IServeSessionDirectory<TSession, TSlot> {
  let host: IServeSessionDirectoryHost<TSession, TSlot> | undefined;

  const attached = (): IServeSessionDirectoryHost<TSession, TSlot> => {
    if (host === undefined) throw new Error('Sessions are not available yet.');
    return host;
  };

  const listFor = (
    target: IServeSessionDirectoryHost<TSession, TSlot>,
    current: TSession,
  ): ISessionListing => {
    const live = new Map(target.pool.listLive().map((row) => [row.sessionId, row.clients]));
    const resumable = listResumableSessions(target.store, target.cwd);
    const unopened = resumable.locked + resumable.noKeys;
    const sessions: ISessionListingEntry[] = resumable.sessions.map((summary) => {
      const clients = live.get(summary.id);
      return { ...summary, live: clients !== undefined, clients: clients ?? 0 };
    });
    return {
      currentSessionId: current.getSession().getSessionId(),
      sessions,
      // Only unreadable records this workspace can claim as its own — a store shared
      // across workspaces (the user-level store) holds legacy records from every folder ever worked
      // in there, and a brand-new folder must not be told about all of them.
      unreadableSessionIds: listUnreadableSessionsForWorkspace(target.store, target.cwd).map(
        (entry) => entry.id,
      ),
      // Every sealed session this host cannot open, so that a client never shows "no sessions" while
      // some are only sealed. Neither its workspace nor why it does not open (keys locked, or none
      // here) can be told, so this is the store's whole count, and the reason stays in this process.
      ...(unopened > 0 ? { lockedSessionCount: unopened } : {}),
    };
  };

  /** This binding's own session id, or `undefined` while it has not named itself yet. */
  const currentSessionIdOf = (
    binding: IServeSessionPoolBinding<TSession, TSlot>,
  ): string | undefined => {
    try {
      return binding.slot.current.getSession().getSessionId();
    } catch {
      return undefined;
    }
  };

  /** How many clients BESIDES this binding are on a session, from the pool's live rows. */
  const otherClientsOn = (
    target: IServeSessionDirectoryHost<TSession, TSlot>,
    binding: IServeSessionPoolBinding<TSession, TSlot>,
  ): ((sessionId: string) => number) => {
    const live = new Map(target.pool.listLive().map((row) => [row.sessionId, row.clients]));
    const currentId = currentSessionIdOf(binding);
    return (sessionId) => {
      const clients = live.get(sessionId);
      if (clients === undefined) return 0;
      return clients - (sessionId === currentId ? 1 : 0);
    };
  };

  /**
   * Whether a session id is held by a writer this pool does not run: its writer claim is taken by
   * another process or store instance of this workspace, by a child the record is lent to, or by a
   * session of this process still closing. The pool knows nothing of those, and moving a client there
   * would be refused when the claim is taken. A session the pool runs holds its own claim, which says
   * nothing more, so it is never held elsewhere. The claim stays the only fence; this only avoids
   * asking for a session that is held.
   */
  const isHeldElsewhere = (
    target: IServeSessionDirectoryHost<TSession, TSlot>,
  ): ((sessionId: string) => boolean) => {
    const live = new Set(target.pool.listLive().map((row) => row.sessionId));
    return (sessionId) => !live.has(sessionId) && target.store.hasWriter(sessionId);
  };

  /**
   * Whether "New session" must not land on a session id. A session this pool runs is busy when it has
   * work of its own in progress: a background task or a self-paced loop outlives the client that
   * started it, so it can be busy with zero clients on it, and reusing that row would land someone in
   * the middle of that work. Any other session is taken when it is {@link isHeldElsewhere}.
   */
  const isSessionUnavailable = (
    target: IServeSessionDirectoryHost<TSession, TSlot>,
  ): ((sessionId: string) => boolean) => {
    const live = new Map(target.pool.listLive().map((row) => [row.sessionId, row.session]));
    const heldElsewhere = isHeldElsewhere(target);
    return (sessionId) => {
      const session = live.get(sessionId);
      return session !== undefined ? isSessionBusy(session) : heldElsewhere(sessionId);
    };
  };

  const bindTo = (
    target: IServeSessionDirectoryHost<TSession, TSlot>,
    role: TSessionBindingRole,
  ): IServeOwnerBinding<TSlot> => {
    const binding = target.pool.bind(role);
    let changing = false;
    let released = false;
    let pending:
      | { readonly sessionId: string; readonly digest: string; readonly questionId: string }
      | undefined;
    let accepting: AbortController | undefined;
    const invalidate = (): void => {
      pending = undefined;
      accepting?.abort();
      accepting = undefined;
    };

    /** Why this client cannot leave its session now, if it cannot. */
    const refusalToLeave = (): SessionChangeRefusal | undefined => {
      if (target.isStopping?.() === true) {
        return new SessionChangeRefusal('stopping', STOPPING_MESSAGE);
      }
      // A running turn, queued messages or background work go on in the pool without this client.
      // A prompt does not: with no driver left on the session, nobody could answer it.
      if (
        binding.isLastDriver() &&
        binding.slot.current.getLocalActivityStatus() === 'needs-input'
      ) {
        return new SessionChangeRefusal(
          'prompt_pending',
          'Answer or dismiss the pending prompt first: no other client driving this session could answer it.',
        );
      }
      return undefined;
    };

    const changeTo = async (
      resumeSessionId: string | undefined,
      accepted?: { readonly digest: string; readonly signal: AbortSignal },
    ): Promise<void> => {
      const interrupted = (): boolean => released || accepted?.signal.aborted === true;
      if (interrupted()) throw new Error('This session decision is no longer active.');
      if (target.isStopping?.() === true) {
        throw new SessionChangeRefusal('stopping', STOPPING_MESSAGE);
      }
      if (changing) {
        throw new SessionChangeRefusal(
          'in_progress',
          'Another session change is already under way.',
        );
      }
      const refusal = refusalToLeave();
      if (refusal !== undefined) throw refusal;
      changing = true;
      try {
        // Initialized means saved: a new session is listed from here on.
        const lease =
          accepted === undefined
            ? await target.pool.acquire(resumeSessionId)
            : await target.pool.acquireAccepted(resumeSessionId!, accepted.digest, accepted.signal);
        try {
          // Starting the next session takes time, and this client still reaches its session meanwhile:
          // a prompt that opened since the first check is one only it may be left to answer.
          const lateRefusal = refusalToLeave();
          if (lateRefusal !== undefined || interrupted()) {
            throw lateRefusal ?? new Error('This session decision is no longer active.');
          }
          binding.moveTo(lease);
        } finally {
          // No-op after a successful move; otherwise releases the hold even if a late check throws.
          lease.cancel();
        }
      } finally {
        changing = false;
      }
    };

    const directory: ISessionDirectory = {
      listSessions: () => listFor(target, binding.slot.current),
      getCurrentSessionId: () => binding.slot.current.getSession().getSessionId(),
      async switchSession(sessionId) {
        invalidate();
        if (sessionId === binding.slot.current.getSession().getSessionId()) return;
        if (
          listUnreadableSessionsForWorkspace(target.store, target.cwd).some(
            (entry) => entry.id === sessionId,
          )
        ) {
          throw new SessionChangeRefusal(
            'unreadable',
            `Session ${sessionId} was saved in a form this version cannot read.`,
          );
        }
        // A sealed session this process cannot open is not in the listing, so it would read as unknown.
        const lockedReason = lockedSessionReason(target.store, sessionId);
        if (lockedReason !== undefined) {
          throw new SessionChangeRefusal(
            'unreadable',
            lockedSessionMessage(sessionId, lockedReason),
          );
        }
        const summary = listResumableSessionSummaries(target.store, target.cwd).find(
          (candidate) => candidate.id === sessionId,
        );
        if (summary === undefined) {
          throw new SessionChangeRefusal(
            'unknown_session',
            `No session ${sessionId} in this workspace.`,
          );
        }
        // A record nobody vouched for is not started from disk: no client can say yet that it is the
        // owner's. A session the pool already runs is the one its claim holds, and stays reachable.
        const live = target.pool.listLive().some((row) => row.sessionId === sessionId);
        if (!live && summary.authorship === 'unverified') {
          throw new SessionChangeRefusal(
            'unverified',
            new SessionAuthorshipRefusedError(sessionId, 'unverified').message,
          );
        }
        await changeTo(sessionId);
      },
      async newSession() {
        invalidate();
        // Reuse an existing empty session of this workspace that no other client is on, has no work
        // of its own in progress and no writer holding it, rather than adding another one to the list
        // every time this is pressed, or joining someone into a background task/loop still running on
        // it, or asking for a session another process holds.
        const reusable = resolveReusableEmptySessionId(target.store, target.cwd, {
          otherClientsOf: otherClientsOn(target, binding),
          isBusy: isSessionUnavailable(target),
        });
        await changeTo(reusable);
      },
      async renameSession(sessionId, name) {
        const known = listResumableSessionSummaries(target.store, target.cwd).some(
          (summary) => summary.id === sessionId,
        );
        if (!known) {
          // A sealed session this process cannot open is not in the listing, so it would read as unknown.
          const lockedReason = lockedSessionReason(target.store, sessionId);
          if (lockedReason !== undefined) {
            throw new Error(lockedSessionMessage(sessionId, lockedReason));
          }
          throw new Error(`No session ${sessionId} in this workspace.`);
        }
        // A live session keeps its own name in memory and writes it back on every persist (a turn,
        // a background task, a goal step, …), which would silently undo a rename made only on disk —
        // this path is for a row that is not live. The CURRENT session's own rename path (the
        // `/rename` command) goes through the live session instead, so its in-memory name and
        // broadcast stay correct; a session live for some OTHER client has no such path available to
        // this binding, so it is refused rather than risked.
        if (target.pool.listLive().some((row) => row.sessionId === sessionId)) {
          throw new Error(
            `Session ${sessionId} is open now; renaming it here would be overwritten the next ` +
              'time it saves. Switch to it to rename it, or wait for it to close.',
          );
        }
        try {
          persistSessionRename(target.store, sessionId, name);
        } catch (error) {
          // A writer this pool does not run — another process, a subagent the record is lent to, or a
          // session of this process still closing — refuses the write itself, in words that name it.
          throw claimChangeRefusal(error) ?? error;
        }
      },
      async deleteSession(sessionId) {
        if (target.isStopping?.() === true) {
          throw new SessionDeleteRefusal('stopping', STOPPING_MESSAGE);
        }
        const known = listResumableSessionSummaries(target.store, target.cwd).some(
          (summary) => summary.id === sessionId,
        );
        if (!known) {
          // A sealed session this process cannot open is not in the listing, and its workspace
          // cannot be told either, so it is refused by name rather than deleted or called unknown.
          const lockedReason = lockedSessionReason(target.store, sessionId);
          if (lockedReason !== undefined) {
            throw new SessionDeleteRefusal('failed', lockedSessionMessage(sessionId, lockedReason));
          }
          throw new SessionDeleteRefusal(
            'unknown_session',
            `No session ${sessionId} in this workspace.`,
          );
        }
        const isCurrent = sessionId === currentSessionIdOf(binding);
        const liveEntry = target.pool.listLive().find((row) => row.sessionId === sessionId);
        if (liveEntry !== undefined) {
          const others = liveEntry.clients - (isCurrent ? 1 : 0);
          if (others > 0) {
            throw new SessionDeleteRefusal(
              'live_elsewhere',
              'Another client is on this session; it cannot be deleted while someone else is using it.',
            );
          }
          // The same completeness `SessionPool` itself uses to decide whether a session may be
          // closed: a running turn, a pending prompt, a live background task, or an unexpired
          // self-paced loop — not only "mid-turn", which missed the other three.
          if (isSessionBusy(liveEntry.session)) {
            throw new SessionDeleteRefusal(
              'running',
              'This session has work in progress; wait for it to finish, then delete it.',
            );
          }
        }
        // Refused before this binding is moved: nothing here lets the primary's record go.
        if (liveEntry?.session === target.primary) {
          throw new SessionDeleteRefusal('running', PRIMARY_SESSION_DELETE_MESSAGE);
        }
        if (isCurrent) {
          // Switch this binding away before the record it is on disappears: to another session of
          // this workspace when one exists, newest first, or a fresh one when this was the only one
          // or every other one is held. A record nobody vouched for is never landed in unasked, and
          // neither is one another writer holds: its claim would be refused and the delete with it.
          const heldElsewhere = isHeldElsewhere(target);
          const nextExisting = listResumableSessionSummaries(target.store, target.cwd).find(
            (summary) =>
              summary.id !== sessionId &&
              summary.authorship !== 'unverified' &&
              !heldElsewhere(summary.id),
          )?.id;
          await changeTo(nextExisting);
        }
        // The pool's own session of that id lets the record go first; one it cannot close now has a
        // client or work again, and anything else that writes the record is another writer, which
        // refuses the delete itself in words that name it.
        if (!(await target.pool.retire(sessionId))) {
          throw new SessionDeleteRefusal(
            'running',
            'This session is still open in this runtime, with a client or work in progress; wait ' +
              'for it to close, then delete it.',
          );
        }
        try {
          target.store.delete(sessionId);
        } catch (error) {
          throw claimDeleteRefusal(error) ?? error;
        }
      },
    };

    const ownerDirectory: IServeOwnerDirectory = {
      question(sessionId) {
        invalidate();
        if (released || role !== 'drive' || target.isStopping?.() === true) {
          return { kind: 'refused', message: 'This session decision is no longer active.' };
        }
        if (target.pool.listLive().some((row) => row.sessionId === sessionId))
          return { kind: 'open' };
        const summary = listResumableSessionSummaries(target.store, target.cwd).find(
          (candidate) => candidate.id === sessionId,
        );
        if (summary === undefined)
          return { kind: 'refused', message: `No session ${sessionId} in this workspace.` };
        const outcome = target.store.load(sessionId);
        const refusal = resumeRefusal(sessionId, outcome, false);
        if (refusal !== undefined) return { kind: 'refused', message: refusal.message };
        if (outcome.status === 'valid' && outcome.record.cwd !== target.cwd) {
          return { kind: 'refused', message: `No session ${sessionId} in this workspace.` };
        }
        if (outcome.status !== 'valid' || outcome.authorship !== 'unverified')
          return { kind: 'open' };
        if (
          target.ownerReviewHasUncancellableSandbox === true ||
          outcome.record.sandboxSnapshotId
        ) {
          return { kind: 'refused', message: OWNER_SANDBOX_REVIEW_UNAVAILABLE };
        }
        if (outcome.digest === undefined || !/^[a-f0-9]{64}$/.test(outcome.digest)) {
          return { kind: 'refused', message: unacceptableSessionMessage(sessionId) };
        }
        pending = { sessionId, digest: outcome.digest, questionId: globalThis.crypto.randomUUID() };
        return {
          kind: 'accept',
          digest: outcome.digest,
          questionId: pending.questionId,
          notice: unverifiedSessionNotice(sessionId),
          question: UNVERIFIED_SESSION_QUESTION,
        };
      },
      async openAccepted(sessionId, digest, questionId, signal) {
        if (
          released ||
          role !== 'drive' ||
          signal.aborted ||
          pending?.sessionId !== sessionId ||
          pending.digest !== digest ||
          pending.questionId !== questionId
        ) {
          throw new Error('This session decision is no longer active.');
        }
        pending = undefined;
        const controller = new AbortController();
        accepting = controller;
        const cancel = (): void => controller.abort();
        signal.addEventListener('abort', cancel, { once: true });
        if (signal.aborted) controller.abort();
        try {
          await changeTo(sessionId, { digest, signal: controller.signal });
        } finally {
          signal.removeEventListener('abort', cancel);
          if (accepting === controller) accepting = undefined;
        }
      },
      invalidate,
    };
    const guarded = async <T>(work: () => Promise<T>, refusal: () => Error): Promise<T> => {
      if (target.sessionActivity === undefined) return work();
      const release = target.sessionActivity.enter();
      if (release === undefined) throw refusal();
      try {
        return await work();
      } finally {
        release();
      }
    };
    const changeRefusal = (): Error =>
      new SessionChangeRefusal('stopping', 'This agent is temporarily unavailable.');
    const guardedDirectory: ISessionDirectory = {
      ...directory,
      switchSession: (id) => guarded(() => directory.switchSession(id), changeRefusal),
      newSession: () => guarded(() => directory.newSession(), changeRefusal),
      renameSession: (id, name) => guarded(() => directory.renameSession(id, name), changeRefusal),
      deleteSession: (id) =>
        guarded(
          () => directory.deleteSession(id),
          () => new SessionDeleteRefusal('stopping', 'This agent is temporarily unavailable.'),
        ),
    };
    const guardedOwnerDirectory: IServeOwnerDirectory = {
      ...ownerDirectory,
      openAccepted: (id, digest, questionId, signal) =>
        guarded(() => ownerDirectory.openAccepted(id, digest, questionId, signal), changeRefusal),
    };
    return {
      session: binding.slot,
      directory: guardedDirectory,
      ownerDirectory: guardedOwnerDirectory,
      release: () => {
        released = true;
        invalidate();
        binding.release();
      },
    };
  };

  return {
    attach(next) {
      host = next;
    },
    bind(role) {
      return bindTo(attached(), role);
    },
    bindOwner(role) {
      return bindTo(attached(), role);
    },
    listSessions(): ISessionListing {
      const target = attached();
      return listFor(target, target.primary);
    },
  };
}
