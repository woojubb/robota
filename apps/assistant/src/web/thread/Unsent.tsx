/** Words that are not in the conversation yet. They stand there at once; what is wrong is said below. */
import { useEffect, useState } from 'react';

import { useDesk } from '../app/desk';
import type { IUnsent } from '../app/outbox';
import { useWords } from '../app/words';
import { words } from '../messages/thread';
import { Button } from '../ui';
import { Mine } from './Item';

/** Sending takes a moment; words about it would only flicker. */
const SAY_SENDING_AFTER_MS = 3_000;

export function heldWords(t: typeof words.ko.held, why: IUnsent['why']): string {
  return why === 'old' || why === 'full' || why === 'person_daily_limit' ? t[why] : t.refused;
}

/** `onActed`: the button that was pressed goes away, and the keyboard needs another place. */
export function Unsent({ unsent, onActed }: { unsent: IUnsent; onActed: () => void }) {
  const t = useWords(words);
  const { sendNow, discard } = useDesk();
  const [slow, setSlow] = useState(false);
  const { id, text, state, why, stuck } = unsent;
  useEffect(() => {
    if (state !== 'sending') return setSlow(false);
    const timer = setTimeout(() => setSlow(true), SAY_SENDING_AFTER_MS);
    return () => clearTimeout(timer);
  }, [state]);
  const act = (what: (id: string) => void) => () => {
    what(id);
    onActed();
  };
  return (
    <div className="unsent" data-held={state === 'held' ? '' : undefined}>
      <Mine text={text} />
      {state === 'held' ? (
        <div className="fate" role="group" aria-label={heldWords(t.held, why)}>
          <span>{heldWords(t.held, why)}</span>
          <Button onClick={act(sendNow)}>{t.sendNow}</Button>
          <Button kind="quiet" onClick={act(discard)}>
            {t.discard}
          </Button>
        </div>
      ) : null}
      {state === 'sending' && slow ? (
        <p className="fate">{stuck ? t.offlineWords : t.sending}</p>
      ) : null}
    </div>
  );
}
