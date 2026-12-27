/**
 * Session picker component for /resume command.
 * Shows a list of sessions for the current cwd.
 */

import {
  filterSessionSummaries,
  sessionActivity,
  type TSessionActivityFilter,
} from '@robota-sdk/agent-ui';
import { Box } from 'ink';
import React, { useState } from 'react';

import { SELECTION_INDICATOR, SELECTION_INDICATOR_NONE } from './key-hint-footer.js';
import { useKeybindingActions } from './keybindings/keybindings-context.js';
import ListPicker from './ListPicker.js';
import { Text } from './SafeText.js';
import { shortSessionId } from './short-session-id.js';
import TextPrompt from './TextPrompt.js';
import { usePalette } from './theme/index.js';

import type { ISessionListingEntry } from '@robota-sdk/agent-interface/session';

const NEXT_FILTER: Record<TSessionActivityFilter, TSessionActivityFilter> = {
  all: 'needs-input',
  'needs-input': 'working',
  working: 'all',
};
const ACTIVITY = { all: 'All', 'needs-input': 'Waiting', working: 'Working', idle: 'Idle' };

const SESSION_PREVIEW_DISPLAY_LENGTH = 60;

/**
 * Fixed text at the head of a record nothing shows the owner wrote. The name and preview on its row
 * are the record's own word, so the picker says so first, in words that are not, and cuts the name
 * short so nothing the record says can push the marker off its row.
 */
const UNVERIFIED_MARKER = 'unverified';
const UNVERIFIED_NAME_DISPLAY_LENGTH = 32;

/** What a row calls its session: a record's own name, cut short when nothing vouches for it. */
function rowName(session: ISessionListingEntry): string {
  const name = session.name ?? shortSessionId(session.id);
  if (session.authorship !== 'unverified' || name.length <= UNVERIFIED_NAME_DISPLAY_LENGTH) {
    return name;
  }
  return `${name.slice(0, UNVERIFIED_NAME_DISPLAY_LENGTH)}...`;
}

/**
 * `● live · 2 clients` on a host that keeps sessions live: the session runs there now, and that many
 * clients are on it. Null for a stored session, and for a host that says neither.
 */
export function sessionLiveBadge(session: ISessionListingEntry): string | null {
  const parts: string[] = [];
  if (session.live === true) parts.push('● live');
  const activity = sessionActivity(session);
  if (activity) parts.push(ACTIVITY[activity]);
  if (session.clients !== undefined && session.clients > 0) {
    parts.push(`${session.clients} ${session.clients === 1 ? 'client' : 'clients'}`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** A short date and time in the locale and zone of the machine the picker is read on. */
function inLocalTime(updatedAt: Date): string {
  return updatedAt.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

interface IProps {
  sessions: readonly ISessionListingEntry[];
  /** How a row says when its session was last updated. Default: in local time. */
  formatUpdatedAt?: (updatedAt: Date) => string;
  onSelect: (sessionId: string) => void;
  onCancel: () => void;
}

export default function SessionPicker({
  sessions,
  formatUpdatedAt = inLocalTime,
  onSelect,
  onCancel,
}: IProps): React.ReactElement {
  const palette = usePalette();
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(false);
  const [activity, setActivity] = useState<TSessionActivityFilter>('all');
  const showActivity = activity !== 'all' || sessions.some(sessionActivity);
  const filtering = query !== '' || activity !== 'all';
  const visible = filterSessionSummaries(sessions, { query, activity });

  // Let the user's list bindings take precedence. Editing replaces the picker so Enter and
  // screen-reader digits always have a single owner.
  useKeybindingActions(
    'list-picker',
    (actions, input, key, consumed) => {
      if (!visible.length && actions.includes('cancel')) onCancel();
      if (consumed || key.meta) return;
      if (key.ctrl) {
        if (input === 'u') {
          setQuery('');
          setActivity('all');
        }
      } else if (input === '/') setEditing(true);
      else if (key.tab && showActivity) setActivity((value) => NEXT_FILTER[value]);
    },
    { isActive: !editing },
  );

  if (editing) {
    return (
      <TextPrompt
        title="Search sessions"
        description="Find a name, first request title, reply preview or ID."
        placeholder="Leave blank to clear the search"
        allowEmpty
        onSubmit={(value) => {
          setQuery(value.trim());
          setEditing(false);
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }
  return (
    <Box flexDirection="column" paddingX={1} marginBottom={1}>
      <Text bold color={palette.text.accent}>
        Select a session to resume:
      </Text>
      <Text dimColor>
        / Search{showActivity ? ` · Tab Activity (${ACTIVITY[activity]})` : ''}
        {filtering ? ' · Ctrl+U Reset' : ''}
      </Text>
      {query ? <Text>Search: {query}</Text> : null}
      {!visible.length ? (
        <Text>No matching sessions</Text>
      ) : (
        <ListPicker<ISessionListingEntry>
          key={`${activity}:${query}`}
          items={visible}
          renderItem={(session: ISessionListingEntry, isSelected: boolean) => {
            const badge = sessionLiveBadge(session);
            const preview = session.preview
              ? session.preview.slice(0, SESSION_PREVIEW_DISPLAY_LENGTH) +
                (session.preview.length > SESSION_PREVIEW_DISPLAY_LENGTH ? '...' : '')
              : '';
            return (
              <Text>
                {isSelected ? SELECTION_INDICATOR : SELECTION_INDICATOR_NONE}
                {session.authorship === 'unverified' ? (
                  <>
                    <Text dimColor>{UNVERIFIED_MARKER}</Text>
                    {'  '}
                  </>
                ) : null}
                <Text bold>{rowName(session)}</Text>
                {'  '}
                <Text dimColor>{formatUpdatedAt(new Date(session.updatedAt))}</Text>
                {'  '}
                <Text dimColor>msgs: {session.messageCount}</Text>
                {badge !== null ? (
                  <>
                    {'  '}
                    <Text color={palette.text.success}>{badge}</Text>
                  </>
                ) : null}
                {preview ? (
                  <>
                    {'\n    '}
                    <Text dimColor>{preview}</Text>
                  </>
                ) : null}
              </Text>
            );
          }}
          onSelect={(session: ISessionListingEntry) => onSelect(session.id)}
          onCancel={onCancel}
        />
      )}
    </Box>
  );
}
