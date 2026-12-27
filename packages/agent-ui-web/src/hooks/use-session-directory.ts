import { useProductIdentity } from '../product-identity.js';
import { useCallback, useRef, useState } from 'react';

import type { IWsSessionState, TSessionListing, TSessionsError } from './session-client-types.js';
import type { TClientMessage } from '../client/ws-session-client.js';
import type { TServerMessage } from '@robota-sdk/agent-transport';

type TSessionDirectoryState = Pick<
  IWsSessionState,
  | 'sessionListing'
  | 'sessionsError'
  | 'requestSessions'
  | 'switchSession'
  | 'newSession'
  | 'renameSessionInList'
  | 'deleteSession'
  | 'sessionSidebarOpen'
  | 'setSessionSidebarOpen'
>;

let requestCounter = 0;
const SESSION_SELECTION_TIMEOUT_MS = 15_000;

interface IPendingSessionSelection {
  readonly requestId: string;
  readonly expectedSessionId: string | undefined;
  readonly initialSessionId: string;
  readonly resolve: (sessionId: string) => void;
  readonly reject: (error: Error) => void;
  readonly timeout: ReturnType<typeof setTimeout>;
}

export interface ISessionBindingAccess {
  /** The current connection's binding. Its value is cleared when the connection drops. */
  readonly boundSessionId: string | null;
  /** Resolve only when this connection is confirmed on the requested or newly created session. */
  selectSession(sessionId?: string): Promise<string>;
  /** Synchronous guard for controls that act on a specific session. */
  isBoundToSession(sessionId: string): boolean;
}
function nextRequestId(
  kind: 'sessions' | 'session_change' | 'session_rename' | 'session_delete',
): string {
  requestCounter += 1;
  return `${kind}_${requestCounter}_${Date.now()}`;
}

/** A host that keeps several sessions live says which rows are; an older host says nothing. */
function keepsSessionsLive(listing: TSessionListing): boolean {
  return listing.sessions.some((row) => typeof row.live === 'boolean');
}

/**
 * A reload — a desktop Reconnect's, or the person's own — loses every bit of JS state, so the
 * session to go back to cannot live in a ref like `lastSwitchedIdRef` below. `sessionStorage` survives
 * the reload (and only that tab), so it carries the id across it. Namespaced so a page hosting other
 * state under the same origin does not collide.
 */
function restoreSessionStorageKey(namespace: string): string {
  return `${namespace}.restoreSessionId`;
}

/**
 * Remember `sessionId` so a reload can switch back to it once the first session listing arrives (see
 * {@link useSessionDirectoryState}). The surface does this itself whenever its session changes; a
 * host that restarts the runtime before reloading may do it too. Best-effort: a host whose storage is
 * unavailable simply lands on whatever session the daemon puts a fresh connection on.
 */
export function rememberSessionForRestore(namespace: string, sessionId: string): void {
  try {
    window.sessionStorage.setItem(restoreSessionStorageKey(namespace), sessionId);
  } catch {
    /* storage unavailable — nothing to restore after the reload */
  }
}

function readStoredRestoreId(namespace: string): string | null {
  try {
    return window.sessionStorage.getItem(restoreSessionStorageKey(namespace));
  } catch {
    return null;
  }
}

function clearStoredRestoreId(namespace: string): void {
  try {
    window.sessionStorage.removeItem(restoreSessionStorageKey(namespace));
  } catch {
    /* noop — nothing was readable to begin with */
  }
}

/** A wide window starts with the sidebar open; a narrow one keeps the conversation in view. */
function initialSidebarOpen(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia('(min-width: 768px)').matches;
}

/**
 * The host's session list beside the conversation: requests correlated by id (the latest
 * wins), the start/switch commands, and whether the sidebar is shown.
 *
 * A host that keeps sessions live binds each connection to its own session and puts a new connection
 * on its primary one. After a reconnect to such a host this surface goes back to the session it was
 * on; an older host has one session for everyone, so there is nothing to go back to.
 */
export function useSessionDirectoryState(
  send: (msg: TClientMessage) => void,
  isObserving: () => boolean,
  restoreSession: boolean,
  hosted: boolean,
  sendSelection: (msg: TClientMessage) => void,
  maySelectSession: () => boolean,
): TSessionDirectoryState &
  ISessionBindingAccess & {
    handleSessionsMessage: (msg: TServerMessage) => boolean;
    /** Whether the host can list sessions, as far as its last answer says. */
    canListSessions: () => boolean;
    /** The host made `sessionId` current; show it as current until the fresh list arrives. */
    markCurrent: (sessionId: string, requestId?: string) => void;
    /** The connection is (re)established: the next listing decides whether to go back. */
    armRestore: () => void;
    /** Discard state confirmed only on the previous connection. */
    clearBinding: () => void;
    /** Whether this status names the requested chat on the current hosted connection. */
    confirmHostedSession: (sessionId: string) => boolean;
    refuseSelection: (message: string, requestId?: string) => void;
  } {
  const {
    storage: { browserNamespace },
  } = useProductIdentity();
  const [sessionListing, setSessionListing] = useState<TSessionListing | null>(null);
  const [sessionsError, setSessionsError] = useState<TSessionsError | null>(null);
  const [sessionSidebarOpen, setSessionSidebarOpen] = useState(initialSidebarOpen);
  const [boundSessionId, setBoundSessionId] = useState<string | null>(null);
  const latestRequestRef = useRef<string | null>(null);
  const notAvailableRef = useRef(false);

  const requestSessions = useCallback((): void => {
    const requestId = nextRequestId('sessions');
    latestRequestRef.current = requestId;
    send({ type: 'list-sessions', requestId });
  }, [send]);
  // Only the hosted protocol asks for an acknowledgment when the current session is reused.
  const currentIdRef = useRef<string | null>(null);
  const sideTargetRef = useRef<string | null>(null);
  const pendingSelection = useRef<IPendingSessionSelection | undefined>(undefined);
  const noteBinding = useCallback((sessionId: string): void => {
    currentIdRef.current = sessionId;
    setBoundSessionId(sessionId);
  }, []);
  const isBoundToSession = useCallback(
    (sessionId: string): boolean => currentIdRef.current === sessionId,
    [],
  );
  const refuseSelection = useCallback((message: string, requestId?: string): void => {
    const pending = pendingSelection.current;
    if (!pending || (requestId !== undefined && pending.requestId !== requestId)) return;
    pendingSelection.current = undefined;
    clearTimeout(pending.timeout);
    pending.reject(new Error(message));
  }, []);
  const selectSession = useCallback(
    (sessionId?: string): Promise<string> => {
      const initialSessionId = currentIdRef.current;
      if (initialSessionId === null || isObserving())
        return Promise.reject(new Error('This connection cannot select a session yet.'));
      if (pendingSelection.current !== undefined || !maySelectSession())
        return Promise.reject(new Error('Another session change is already in progress.'));
      if (!hosted && sessionId === initialSessionId) return Promise.resolve(sessionId);
      const requestId = nextRequestId('session_change');
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          refuseSelection('The host did not confirm the side chat.', requestId);
        }, SESSION_SELECTION_TIMEOUT_MS);
        pendingSelection.current = {
          requestId,
          expectedSessionId: sessionId,
          initialSessionId,
          resolve,
          reject,
          timeout,
        };
        sendSelection(
          sessionId === undefined
            ? { type: 'new-session', requestId }
            : { type: 'switch-session', sessionId, requestId },
        );
      });
    },
    [hosted, isObserving, maySelectSession, refuseSelection, sendSelection],
  );
  const clearBinding = useCallback((): void => {
    latestRequestRef.current = null;
    currentIdRef.current = null;
    sideTargetRef.current = null;
    setBoundSessionId(null);
    // Retain the saved list during reconnect, but no waiting prompt from the old connection.
    setSessionListing((previous) => previous && ({
      ...previous,
      sessions: previous.sessions.map(({ activity: _activity, ...row }) => row),
    }));
    refuseSelection('The connection closed before the session change was confirmed.');
  }, [refuseSelection]);
  const switchSession = useCallback(
    (sessionId: string): void => {
      if (sessionId === currentIdRef.current) return;
      send({ type: 'switch-session', sessionId, requestId: nextRequestId('session_change') });
    },
    [send, browserNamespace],
  );
  const newSession = useCallback(
    (): void => send({ type: 'new-session', requestId: nextRequestId('session_change') }),
    [send, browserNamespace],
  );
  // Rename or delete a row in the list — current or not. Both answer on their own
  // correlated reply (`session_renamed_in_list`/`session_deleted`, or a `_failed` counterpart); the
  // reducer in `useSessionClient` refreshes the listing on success and raises a notice on failure.
  const renameSessionInList = useCallback(
    (sessionId: string, name: string): void =>
      send({ type: 'rename-session', sessionId, name, requestId: nextRequestId('session_rename') }),
    [send, browserNamespace],
  );
  const deleteSession = useCallback(
    (sessionId: string): void =>
      send({ type: 'delete-session', sessionId, requestId: nextRequestId('session_delete') }),
    [send, browserNamespace],
  );

  // The session this surface last moved to, and — once per connection — whether to go back to it.
  const lastSwitchedIdRef = useRef<string | null>(null);
  const restoreTargetRef = useRef<string | null>(null);
  const armRestore = useCallback((): void => {
    if (!restoreSession) return;
    // A new hosted page may have a different authenticated account behind the same URL.
    // Only this page remembers which hosted chat to restore after a socket interruption.
    if (hosted) {
      restoreTargetRef.current = lastSwitchedIdRef.current;
      return;
    }
    // A remembered id (a desktop Reconnect's reload) wins over the same-page target:
    // on a fresh page, `lastSwitchedIdRef` is always null anyway, so this only ever adds a source.
    restoreTargetRef.current = readStoredRestoreId(browserNamespace) ?? lastSwitchedIdRef.current;
  }, [browserNamespace, hosted, restoreSession]);
  const restoreAfterReconnect = useCallback(
    (listing: TSessionListing): void => {
      const target = restoreTargetRef.current;
      if (!hosted) restoreTargetRef.current = null;
      if (target === null) return;
      // Spent on this first listing whether or not the switch below actually happens — a fresh
      // launch with no remembered id never reaches here (target stays null), so nothing switches.
      if (!hosted) clearStoredRestoreId(browserNamespace);
      if (target === listing.currentSessionId) return;
      // An observer never moves the session, so there is nothing to go back to.
      if (isObserving()) return;
      if (!keepsSessionsLive(listing)) return;
      // A session the host no longer lists (an empty one it never saved) is nothing to go back to.
      if (!listing.sessions.some((row) => row.id === target)) return;
      sendSelection({
        type: 'switch-session',
        sessionId: target,
        requestId: nextRequestId('session_change'),
      });
    },
    [sendSelection, browserNamespace, hosted, isObserving],
  );

  const handleSessionsMessage = useCallback(
    (msg: TServerMessage): boolean => {
      if (msg.type !== 'sessions' && msg.type !== 'sessions_error') return false;
      if (msg.requestId !== latestRequestRef.current) return true;
      if (msg.type === 'sessions') {
        notAvailableRef.current = false;
        noteBinding(msg.listing.currentSessionId);
        setSessionListing(msg.listing);
        setSessionsError(null);
        restoreAfterReconnect(msg.listing);
        if (hosted && restoreSession) sendSelection({ type: 'get-status' });
        return true;
      }
      if (!hosted) restoreTargetRef.current = null;
      notAvailableRef.current = msg.code === 'not_available';
      if (msg.code === 'not_available') setSessionListing(null);
      setSessionsError({ code: msg.code, message: msg.message });
      return true;
    },
    [hosted, noteBinding, restoreAfterReconnect, restoreSession, sendSelection],
  );

  const canListSessions = useCallback((): boolean => !notAvailableRef.current, []);
  const markCurrent = useCallback(
    (sessionId: string, requestId?: string): void => {
      if (hosted) latestRequestRef.current = null;
      noteBinding(sessionId);
      const pending = pendingSelection.current;
      if (pending !== undefined && (!hosted || pending.requestId === requestId)) {
        if (
          (pending.expectedSessionId === undefined &&
            (hosted || sessionId !== pending.initialSessionId)) ||
          pending.expectedSessionId === sessionId
        ) {
          if (hosted && !restoreSession) sideTargetRef.current = sessionId;
          pendingSelection.current = undefined;
          clearTimeout(pending.timeout);
          pending.resolve(sessionId);
        } else {
          refuseSelection(
            'The host confirmed a different session than requested.',
            pending.requestId,
          );
        }
      }
      if (restoreSession && !hosted) {
        lastSwitchedIdRef.current = sessionId;
        // A reload lands on the host's primary session; this is what takes it back to the open one.
        rememberSessionForRestore(browserNamespace, sessionId);
      }
      setSessionListing((previous) =>
        previous === null ? previous : { ...previous, currentSessionId: sessionId },
      );
    },
    [browserNamespace, hosted, noteBinding, refuseSelection, restoreSession],
  );

  const confirmHostedSession = useCallback(
    (sessionId: string): boolean => {
      if (currentIdRef.current !== sessionId) return false;
      if (!restoreSession) return sideTargetRef.current === sessionId;
      const target = restoreTargetRef.current;
      if (target !== null && target !== sessionId) return false;
      restoreTargetRef.current = null;
      lastSwitchedIdRef.current = sessionId;
      return true;
    },
    [restoreSession],
  );

  return {
    sessionListing,
    sessionsError,
    boundSessionId,
    selectSession,
    isBoundToSession,
    requestSessions,
    switchSession,
    newSession,
    renameSessionInList,
    deleteSession,
    sessionSidebarOpen,
    setSessionSidebarOpen,
    handleSessionsMessage,
    canListSessions,
    markCurrent,
    armRestore,
    clearBinding,
    confirmHostedSession,
    refuseSelection,
  };
}
