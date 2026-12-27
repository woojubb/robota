import { filterSessionSummaries, sessionActivity, type TSessionActivityFilter } from '@robota-sdk/agent-ui';
import {
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  RefreshCw,
  Search,
  Settings,
  SquarePen,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { ConfirmDialog } from './Dialog.js';
import { activityLabel, currentListing, SessionAttention } from './SessionAttention.js';

import type { IWsSessionState } from '../hooks/useSessionClient.js';

type TListedSession = NonNullable<IWsSessionState['sessionListing']>['sessions'][number];

const FILTERS: readonly [TSessionActivityFilter, string][] = [
  ['all', 'All'],
  ['needs-input', 'Waiting'],
  ['working', 'Working'],
];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "just now", "5m ago", "3h ago", "2d ago", then the date. */
export function formatUpdatedAt(updatedAt: string, now: number = Date.now()): string {
  const at = Date.parse(updatedAt);
  if (Number.isNaN(at)) return '';
  const elapsed = Math.max(0, now - at);
  if (elapsed < MINUTE) return 'just now';
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h ago`;
  if (elapsed < 7 * DAY) return `${Math.floor(elapsed / DAY)}d ago`;
  return new Date(at).toISOString().slice(0, 10);
}

/**
 * A session's title: its name, else its stable first-message title, else "New session".
 * Never `preview` — that field is the raw latest reply, which is what changes every turn and is what
 * this title exists to stop showing.
 */
export function sessionTitle(session: TListedSession): string {
  const name = session.name?.trim();
  if (name) return name;
  const title = session.title?.trim();
  if (title) return title;
  return 'New session';
}

/**
 * The clients on a row besides this surface: its own row counts this surface among them. Null when
 * the host does not count clients, or no one else is there.
 */
export function otherClients(session: TListedSession, isCurrent: boolean): number | null {
  if (session.clients === undefined) return null;
  const others = session.clients - (isCurrent ? 1 : 0);
  return others >= 1 ? others : null;
}

/**
 * The line for sealed sessions the host cannot open: the listing leaves them out, so without it they
 * would read as gone. The host's keys may be locked or may not open them at all, and which does not
 * cross the wire, so it never says to unlock. Same wording as the terminal's for a host's listing,
 * which this package does not depend on.
 */
function lockedSessionsLine(count: number | undefined): string | null {
  if (count === undefined || count <= 0) return null;
  return count === 1
    ? '1 saved session is sealed and not listed here.'
    : `${count} saved sessions are sealed and not listed here.`;
}

/** Where a row's context menu opens: the point the mouse or the "More" button gave it. */
interface IMenuAnchor {
  readonly sessionId: string;
  readonly x: number;
  readonly y: number;
}

/**
 * This workspace's sessions on the left of the conversation, as in Claude Code Desktop:
 * start a new one, or click another to make it current. Rows the host could not read are listed,
 * disabled, so a damaged session never looks deleted. A refused switch comes back as a notice.
 * A host that keeps several sessions live marks the rows running now and counts who else is on them.
 *
 * Each row also carries a "More" menu (or right-click) with Rename (inline) and Delete
 * (confirmed). Rename on the current row reuses the `/rename` command, which also updates the live
 * session's own name and title bar; rename on any other row writes the stored record directly.
 */
export function SessionSidebar({
  state,
  brand,
  className,
}: {
  state: IWsSessionState;
  /** The app's name, shown at the top of the sidebar while it is open. */
  brand?: React.ReactNode;
  className?: string;
}): React.ReactElement {
  const listing = state.sessionListing ?? null;
  const current = listing?.currentSessionId ?? null;
  const unreadable = listing?.unreadableSessionIds ?? [];
  const lockedLine = lockedSessionsLine(listing?.lockedSessionCount);
  const failed = state.sessionsError?.code === 'list_failed' ? state.sessionsError.message : null;
  // Session switching is disabled while disconnected, like the status chips and
  // the `/` command menu — a switch could not reach the host either.
  const connected = state.status === 'connected';

  const [menu, setMenu] = useState<IMenuAnchor | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // Each row's own "More" button, kept live across re-renders so the delete dialog can send focus
  // back to the exact control that opened it — even though the menu item that was actually clicked
  // is gone by the time the dialog mounts (see `Dialog`'s `restoreFocusTo`).
  const moreButtonRefs = useRef(new Map<string, HTMLButtonElement>());

  // A menu closes on Escape or a click outside it — the usual context-menu contract.
  useEffect(() => {
    if (menu === null) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMenu(null);
    };
    const onPointerDown = (event: MouseEvent): void => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenu(null);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [menu]);

  // A keyboard user who opened the menu lands on its first item, not nowhere.
  useEffect(() => {
    if (menu === null) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [menu]);

  const openMenuAt = (sessionId: string, x: number, y: number): void => setMenu({ sessionId, x, y });

  const startRename = (session: TListedSession): void => {
    setMenu(null);
    setRenamingId(session.id);
    setRenameValue(sessionTitle(session));
  };

  const saveRename = (session: TListedSession): void => {
    const name = renameValue.trim();
    setRenamingId(null);
    if (name.length === 0 || name === sessionTitle(session)) return;
    if (session.id === current) {
      // The current session's own rename path: it also updates the live name and title bar.
      state.send({ type: 'command', name: 'rename', args: name });
    } else {
      state.renameSessionInList?.(session.id, name);
    }
  };

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<TSessionActivityFilter>('all');
  const firstResult = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const rows = listing?.sessions ?? [];
  // Keep an active filter in view even after the last live session stops.
  const hasActivity = currentListing(state) !== null && (filter !== 'all' || rows.some(sessionActivity));
  const activity = hasActivity ? filter : 'all';
  const visible = filterSessionSummaries(rows, { query, activity });
  const filtering = query !== '' || activity !== 'all';
  const confirmingSession = rows.find((row) => row.id === confirmDeleteId) ?? null;

  return (
    <aside
      aria-label="Sessions"
      className={`agent-ui flex w-[272px] flex-shrink-0 flex-col overflow-hidden bg-sidebar ${className ?? ''}`}
    >
      <div className="flex h-12 flex-shrink-0 items-center gap-2 px-4">
        {brand}
        <button
          type="button"
          aria-label="Hide sessions"
          title="Hide sessions"
          onClick={() => state.setSessionSidebarOpen?.(false)}
          className="ml-auto rounded-md p-1.5 text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          <PanelLeftClose size={17} strokeWidth={1.75} />
        </button>
      </div>

      <div className="flex-shrink-0 px-2.5 pt-1">
        <button
          type="button"
          disabled={!connected}
          title={connected ? undefined : 'Reconnecting…'}
          onClick={() => state.newSession?.()}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[14px] font-medium text-foreground hover:bg-hover disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
        >
          <SquarePen size={16} strokeWidth={1.75} className="text-muted-foreground" />
          New session
        </button>
        <SessionAttention state={state} />
      </div>

      <div className="flex-1 overflow-y-auto px-2.5 pb-3 pt-4">
        <div className="flex items-center justify-between px-2.5 pb-1">
          <h2 className="text-[12.5px] font-medium text-subtle">Sessions</h2>
          <button
            type="button"
            aria-label="Refresh sessions"
            title="Refresh sessions"
            disabled={!connected}
            onClick={() => state.requestSessions()}
            className="rounded-md p-1.5 text-muted-foreground hover:bg-hover disabled:opacity-60"
          >
            <RefreshCw size={14} />
          </button>
        </div>
        {listing && (
          <div className="mb-2 space-y-2 px-1">
            <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-2.5 text-muted-foreground focus-within:border-accent">
              <Search size={15} aria-hidden="true" />
              <input
                ref={search}
                type="search"
                autoComplete="off"
                aria-label="Search sessions"
                placeholder="Search sessions"
                title="Find a name, title, reply preview or ID. Press Down to focus the first match."
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    firstResult.current?.focus();
                  }
                }}
                className="min-w-0 flex-1 bg-transparent py-1.5 text-[13px] text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
              />
              {filtering && (
                <button
                  type="button"
                  aria-label="Reset filters"
                  title="Reset filters"
                  onClick={() => {
                    setQuery('');
                    setFilter('all');
                    search.current?.focus();
                  }}
                  className="rounded p-1 hover:bg-hover hover:text-foreground"
                >
                  <X size={14} />
                </button>
              )}
            </div>
            {hasActivity && (
              <div role="group" aria-label="Session activity" className="flex gap-1">
                {FILTERS.map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={activity === value}
                    onClick={() => setFilter(value)}
                    className="flex-1 rounded-md py-1 text-[12.5px] text-muted-foreground hover:bg-hover aria-pressed:bg-raised aria-pressed:font-medium aria-pressed:text-foreground"
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            {filtering && (
              <p role="status" className="px-1.5 text-[12.5px] text-subtle">
                {visible.length ? `${visible.length} of ${rows.length} sessions` : 'No matching sessions'}
              </p>
            )}
          </div>
        )}
        {failed !== null ? (
          <p className="px-2.5 py-1 text-[13px] leading-snug text-destructive">{failed}</p>
        ) : null}
        {listing === null && failed === null ? (
          <p className="px-2.5 py-1 text-[13px] text-subtle">Loading sessions…</p>
        ) : null}
        <ul className="space-y-px">
          {visible.map((session, index) => {
            const isCurrent = session.id === current;
            const others = otherClients(session, isCurrent);
            const activity = activityLabel(state, session);
            const isRenaming = renamingId === session.id;
            // The explicit `aria-label` below replaces name-from-content outright, so
            // the live dot's and "N other(s)" span's own text does not reach the accessible name —
            // folded back in here as a description instead, alongside the relative time.
            const statusParts = [
              session.authorship === 'unverified' ? 'Unverified' : null,
              activity ?? (session.live === true ? 'Live' : null),
              others !== null ? `${others} ${others === 1 ? 'other' : 'others'}` : null,
            ].filter((part): part is string => part !== null);
            const statusId = `session-status-${session.id}`;
            const updatedId = `session-updated-${session.id}`;
            const describedBy =
              statusParts.length > 0 ? `${updatedId} ${statusId}` : updatedId;
            return (
              <li key={session.id} className="group relative">
                {isRenaming ? (
                  <input
                    autoFocus
                    aria-label={`Rename ${sessionTitle(session)}`}
                    value={renameValue}
                    onChange={(event) => setRenameValue(event.target.value)}
                    onBlur={() => saveRename(session)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        saveRename(session);
                      } else if (event.key === 'Escape') {
                        event.preventDefault();
                        setRenamingId(null);
                      }
                    }}
                    className="w-full rounded-lg border border-accent bg-raised px-2.5 py-2 text-[14px] text-foreground outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    ref={index === 0 ? firstResult : undefined}
                    aria-current={isCurrent ? 'true' : undefined}
                    // An explicit name + description — the row's own visible text has no
                    // whitespace between its parts, so an unlabelled button reads as one run-together
                    // string ("Title validation fixjust now") to a screen reader.
                    aria-label={sessionTitle(session)}
                    aria-describedby={describedBy}
                    // While disconnected, the tooltip says why instead of previewing.
                    title={connected ? session.preview || session.id : 'Reconnecting…'}
                    disabled={!connected}
                    onClick={() => {
                      if (!isCurrent) state.switchSession?.(session.id);
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      openMenuAt(session.id, event.clientX, event.clientY);
                    }}
                    className={`w-full rounded-lg py-2 pl-2.5 pr-8 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                      isCurrent ? 'bg-raised' : 'hover:bg-hover'
                    }`}
                  >
                    <span
                      className={`block truncate text-[14px] leading-snug ${
                        isCurrent ? 'font-medium text-foreground' : 'text-foreground/85'
                      }`}
                    >
                      {sessionTitle(session)}
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12.5px] tabular-nums text-subtle">
                      {session.authorship === 'unverified' && (
                        <span className="font-medium text-foreground">Unverified</span>
                      )}
                      {activity ? (
                        <span className={session.activity === 'needs-input' ? 'font-medium text-foreground' : 'text-muted-foreground'}>
                          {activity}
                        </span>
                      ) : session.live === true ? (
                        <span
                          title="Live in the host"
                          className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-accent"
                        >
                          <span className="sr-only">live</span>
                        </span>
                      ) : null}
                      <span id={updatedId}>{formatUpdatedAt(session.updatedAt)}</span>
                      {others !== null ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-muted-foreground">
                            {others} {others === 1 ? 'other' : 'others'}
                          </span>
                        </>
                      ) : null}
                      {statusParts.length > 0 ? (
                        <span id={statusId} className="sr-only">
                          {statusParts.join(', ')}
                        </span>
                      ) : null}
                    </span>
                  </button>
                )}
                {!isRenaming ? (
                  <button
                    type="button"
                    ref={(el) => {
                      if (el) moreButtonRefs.current.set(session.id, el);
                      else moreButtonRefs.current.delete(session.id);
                    }}
                    aria-label={`More for ${sessionTitle(session)}`}
                    aria-haspopup="menu"
                    aria-expanded={menu?.sessionId === session.id}
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      openMenuAt(session.id, rect.left, rect.bottom);
                    }}
                    className="absolute right-1 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted-foreground opacity-0 hover:bg-hover hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                  >
                    <MoreHorizontal size={15} strokeWidth={1.75} />
                  </button>
                ) : null}
              </li>
            );
          })}
          {unreadable.length > 0 && (
            // Listed, never dropped, so an unreadable session does not look deleted — but as one
            // folded line: a store can hold many old records, and each is nothing to click.
            <li>
              <details className="px-2.5 py-2 text-[12.5px] text-subtle">
                <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                  {unreadable.length} older {unreadable.length === 1 ? 'session' : 'sessions'} in
                  this folder can&apos;t be opened
                </summary>
                <ul className="mt-1.5 space-y-0.5 font-mono text-[11.5px]">
                  {unreadable.map((id) => (
                    <li key={id} className="truncate">
                      {id}
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          )}
          {lockedLine !== null && (
            <li className="px-2.5 py-2 text-[12.5px] text-subtle">{lockedLine}</li>
          )}
        </ul>
      </div>

      <div className="flex-shrink-0 border-t border-border/60 px-2.5 py-2">
        <button
          type="button"
          aria-label="Settings"
          title="Settings"
          onClick={() => state.openSettings()}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13.5px] text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          <Settings size={16} strokeWidth={1.75} />
          Settings
        </button>
      </div>

      {menu !== null
        ? (() => {
            const session = rows.find((row) => row.id === menu.sessionId);
            if (!session) return null;
            return (
              <div
                ref={menuRef}
                role="menu"
                aria-label={`Actions for ${sessionTitle(session)}`}
                style={{ position: 'fixed', left: menu.x, top: menu.y }}
                className="gui-rise z-40 min-w-[140px] overflow-hidden rounded-lg bg-popover py-1 text-popover-foreground shadow-xl shadow-black/30"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => startRename(session)}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px] hover:bg-hover"
                >
                  <Pencil size={14} strokeWidth={1.75} />
                  Rename
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    setConfirmDeleteId(session.id);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px] text-destructive hover:bg-hover"
                >
                  <Trash2 size={14} strokeWidth={1.75} />
                  Delete…
                </button>
              </div>
            );
          })()
        : null}

      {confirmingSession !== null ? (
        <ConfirmDialog
          open
          title={`Delete "${sessionTitle(confirmingSession)}"?`}
          body="This removes its conversation from this computer."
          confirmLabel="Delete"
          destructive
          restoreFocusTo={moreButtonRefs.current.get(confirmingSession.id) ?? null}
          onCancel={() => setConfirmDeleteId(null)}
          onConfirm={() => {
            state.deleteSession?.(confirmingSession.id);
            setConfirmDeleteId(null);
          }}
        />
      ) : null}
    </aside>
  );
}

/** The collapsed sidebar: a narrow rail that opens it again. */
export function SessionSidebarRail({ state }: { state: IWsSessionState }): React.ReactElement {
  // Starting a session is disabled while disconnected, matching the open sidebar.
  const connected = state.status === 'connected';
  return (
    <div className="flex w-12 flex-shrink-0 flex-col items-center gap-1 bg-sidebar py-2.5">
      <button
        type="button"
        aria-label="Show sessions"
        title="Show sessions"
        onClick={() => state.setSessionSidebarOpen?.(true)}
        className="rounded-md p-1.5 text-muted-foreground hover:bg-hover hover:text-foreground"
      >
        <PanelLeftOpen size={17} strokeWidth={1.75} />
      </button>
      <button
        type="button"
        aria-label="New session"
        title={connected ? 'New session' : 'Reconnecting…'}
        disabled={!connected}
        onClick={() => state.newSession?.()}
        className="rounded-md p-1.5 text-muted-foreground hover:bg-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
      >
        <SquarePen size={16} strokeWidth={1.75} />
      </button>
      <SessionAttention state={state} compact />
      <button
        type="button"
        aria-label="Settings"
        title="Settings"
        onClick={() => state.openSettings()}
        className="mt-auto rounded-md p-1.5 text-muted-foreground hover:bg-hover hover:text-foreground"
      >
        <Settings size={16} strokeWidth={1.75} />
      </button>
    </div>
  );
}
