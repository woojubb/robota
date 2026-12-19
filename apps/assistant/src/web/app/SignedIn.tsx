/** Gives the screens the desk of a signed-in person, and opens the dialog for an entry. */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import type { IEntryInput, IEntryView, IStart } from '../../shared/contract';
import { EntryDialog } from '../agenda';
import { followNotifications } from './address';
import { callAs } from './client';
import { DeskContext } from './desk';
import { createLive } from './live';
import { Shell } from './Shell';
import { keepFocus } from '../ui/focus';
import { LocaleContext } from './words';

export function SignedIn({ start, onSignedOut }: { start: IStart; onSignedOut: () => void }) {
  const [live] = useState(() =>
    createLive(start, { call: callAs(start.person), signedOut: onSignedOut }),
  );
  const [editing, setEditing] = useState<IEntryView | Partial<IEntryInput>>();
  const desk = useSyncExternalStore(live.subscribe, live.desk);
  useEffect(() => live.begin(), [live]);
  useEffect(followNotifications, []);
  useEffect(keepFocus, []);
  const value = useMemo(
    () => ({ ...desk, ...live.actions, editEntry: setEditing }),
    [desk, live, setEditing],
  );
  const { locale } = desk.profile;
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return (
    <LocaleContext value={locale}>
      <DeskContext value={value}>
        <Shell />
        {editing ? <EntryDialog entry={editing} onClose={() => setEditing(undefined)} /> : null}
      </DeskContext>
    </LocaleContext>
  );
}
