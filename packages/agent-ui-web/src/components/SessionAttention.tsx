import { Bell, ChevronRight } from 'lucide-react';
import { useEffect } from 'react';

import type { IWsSessionState, TSessionListing } from '../hooks/session-client-types.js';

type TRow = TSessionListing['sessions'][number];

function currentListing(state: IWsSessionState): TSessionListing | null {
  const listing = state.sessionListing;
  if (
    !listing ||
    state.role !== 'drive' ||
    state.status !== 'connected' ||
    state.sessionReady === false ||
    state.sessionsError
  )
    return null;
  return state.isBoundToSession?.(listing.currentSessionId) === false ? null : listing;
}

function liveActivity(row: TRow): TRow['activity'] {
  if (row.live !== true || row.authorship === 'unverified') return undefined;
  switch (row.activity) {
    case 'needs-input':
    case 'working':
    case 'idle':
      return row.activity;
    default:
      return undefined;
  }
}

const labels = { 'needs-input': 'Needs input', working: 'Working', idle: 'Idle' };

export function activityLabel(state: IWsSessionState, row: TRow): string | null {
  const activity = currentListing(state) && liveActivity(row);
  return activity ? labels[activity] : null;
}

// Other sessions have no event stream on this connection. A listing reads the workspace's
// saved sessions too, so refresh only visible work and wait for each reply.
const PARALLEL_REFRESH_MS = 10_000;

export function SessionAttention({
  state,
  compact = false,
}: {
  state: IWsSessionState;
  compact?: boolean;
}): React.ReactElement | null {
  const listing = currentListing(state);
  const { requestSessions } = state;
  const busy = state.isThinking || state.pendingPrompts?.length > 0;
  useEffect(() => {
    if (!listing?.sessions.some(liveActivity)) return;
    const refresh = () => {
      if (!document.hidden) requestSessions();
    };
    const watch =
      busy ||
      listing.sessions.some(
        (row) => row.live && (row.id !== listing.currentSessionId || row.activity !== 'idle'),
      );
    const timer = watch ? setTimeout(refresh, PARALLEL_REFRESH_MS) : undefined;
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [listing, requestSessions, busy]);

  if (!listing) return null;
  const { sessions, currentSessionId } = listing;
  const current = sessions.findIndex((row) => row.id === currentSessionId);
  const waiting = sessions.filter((row) => liveActivity(row) === 'needs-input');
  if (waiting.length === 0) return null;
  const next =
    sessions.find((row, index) => index > current && liveActivity(row) === 'needs-input') ??
    waiting.find((row) => row.id !== currentSessionId);
  const count = `${waiting.length} waiting`;
  const label = next ? `Go to next waiting session, ${count}` : 'Waiting for your input here';
  return (
    <button
      type="button"
      disabled={!next}
      title={label}
      aria-label={label}
      onClick={() => {
        if (next && currentListing(state)) state.switchSession(next.id);
      }}
      className={`flex items-center rounded-lg bg-warning/10 text-[13px] font-medium text-foreground enabled:hover:bg-warning/20 ${
        compact ? 'flex-col gap-0.5 px-2 py-1.5' : 'w-full gap-2.5 px-2.5 py-2'
      }`}
    >
      <Bell size={16} strokeWidth={1.75} className="text-warning" />
      <span aria-live="polite">{compact ? waiting.length : count}</span>
      {!compact && next ? (
        <span className="ml-auto flex items-center gap-1">
          Go to next <ChevronRight size={14} />
        </span>
      ) : null}
    </button>
  );
}
