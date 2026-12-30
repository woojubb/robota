/**
 * A setting that is saved the moment it is changed. The page shows the new value at once, says when it
 * was kept, and goes back to the old one when it was not.
 */
import { useEffect, useRef, useState } from 'react';

import type { IProfile, TProfileChange } from '../../shared/contract';
import { CallError, failureOf } from '../app/client';
import { useDesk } from '../app/desk';
import { fill, useWords } from '../app/words';
import { useProblemWords, type TProblem } from '../actions/attempt';
import { words } from '../messages/settings';

const SAVED_MS = 2_500;

export interface ISetting {
  profile: IProfile;
  saved: boolean;
  problem?: string;
  change(change: TProfileChange): void;
}

export function useSetting(): ISetting {
  const desk = useDesk();
  const t = useWords(words);
  const explain = useProblemWords();
  const [mine, setMine] = useState<TProfileChange>();
  const [saved, setSaved] = useState(false);
  const [refused, setRefused] = useState<TProblem>();
  const queue = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef(0);

  // The profile was read again: it is what holds, unless a change is still on its way.
  const waits = useRef(0);
  useEffect(() => {
    if (waits.current === 0) setMine(undefined);
  }, [desk.profile]);
  useEffect(() => {
    if (!saved) return undefined;
    const timer = setTimeout(() => setSaved(false), SAVED_MS);
    return () => clearTimeout(timer);
  }, [saved]);

  async function save(change: TProfileChange, number: number): Promise<void> {
    try {
      const { profile } = await desk.call('PATCH /profile', { body: change });
      if (change.browserHost && profile.browserHost !== change.browserHost)
        throw new CallError('unavailable');
      if (number === latest.current) setSaved(true);
      desk.refresh();
    } catch (error) {
      const code = failureOf(error);
      if (code === 'signed_out') desk.signedOut();
      else if (change.browserHost) desk.refresh();
      if (number !== latest.current) return;
      setMine(undefined);
      setRefused(code);
    } finally {
      waits.current -= 1;
    }
  }
  return {
    profile: { ...desk.profile, ...mine },
    saved,
    ...(refused ? { problem: fill(t.undone, { why: explain(refused) }) } : {}),
    change(change) {
      latest.current += 1;
      waits.current += 1;
      const number = latest.current;
      setMine((old) => ({ ...old, ...change }));
      setSaved(false);
      setRefused(undefined);
      // One after the other, so that the last choice is the one that stays.
      queue.current = queue.current.then(() => save(change, number));
    },
  };
}
