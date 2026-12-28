/** What the assistant is doing about the last words: working on it, waiting, or stopped. */
import { useState } from 'react';

import type { ITurnView, TErrorCode } from '../../shared/contract';
import { useDesk } from '../app/desk';
import { nextDay } from '../app/times';
import { fill, useLocale, useWords } from '../app/words';
import { words } from '../messages/thread';
import { Button } from '../ui';
import { BrowserPreview } from './BrowserPreview';
import { whenWords } from './line';

type TThreadWords = typeof words.ko;

function doingWords(t: TThreadWords, { doing = 'thinking', query }: ITurnView): string {
  if (doing !== 'searching') return t.doing[doing];
  return query ? fill(t.doing.searching, { query }) : t.doing.searchingAny;
}

const reasonIn = (
  reasons: Partial<Record<TErrorCode, string>> & { other: string },
  code?: TErrorCode,
) => (code && reasons[code]) || reasons.other;

/** In words, also for those who hear the page. */
export function turnWords(t: TThreadWords, turn: ITurnView, freshAgain: string): string {
  if (turn.state === 'working') return doingWords(t, turn);
  return fill(reasonIn(t[turn.state], turn.reason), { when: freshAgain });
}

export function useTurnWords(turn: ITurnView | undefined): string {
  const t = useWords(words);
  const locale = useLocale();
  const { profile } = useDesk();
  if (!turn) return '';
  const now = Date.now();
  return turnWords(t, turn, whenWords(nextDay(now), now, profile.zone, locale, t));
}

interface ITurnLineProps {
  turn: ITurnView;
  /** The button that was pressed goes away, and the keyboard needs another place. */
  onActed: () => void;
}

export function TurnLine({ turn, onActed }: ITurnLineProps) {
  const t = useWords(words);
  const { items, call, refresh, person, browser } = useDesk();
  const preview = browser?.find((p) => p.person === person && p.turn === turn.id);
  const [asked, setAsked] = useState<'no' | 'yes' | 'failed'>('no');
  const said = useTurnWords(turn);
  // A failure can stand in the conversation as the assistant's own words.
  const told = items.some(({ cause, turn: of }) => cause === 'notice' && of === turn.id);

  async function act(route: 'POST /turns/:id/again' | 'POST /turns/:id/stop') {
    setAsked('yes');
    try {
      await call(route, { params: [turn.id] });
      refresh();
      onActed();
    } catch {
      setAsked('failed');
    }
  }

  return (
    <div className="turn" data-state={turn.state}>
      {told && turn.state === 'failed' ? null : <p>{said}</p>}
      {turn.state === 'failed' ? (
        <Button onClick={() => act('POST /turns/:id/again')} disabled={asked === 'yes'}>
          {t.again}
        </Button>
      ) : (
        <Button kind="quiet" onClick={() => act('POST /turns/:id/stop')} disabled={asked === 'yes'}>
          {turn.state === 'working' ? t.stop : t.stopWaiting}
        </Button>
      )}
      {preview && turn.state === 'working' && asked !== 'yes' ? (
        <BrowserPreview key={preview.expiresAt} preview={preview} />
      ) : null}
      {asked === 'failed' ? <p role="alert">{t.actFailed}</p> : null}
    </div>
  );
}
