/** Taking back one's own words: what goes with them is said before it does. */
import { useState } from 'react';

import type { IItem } from '../../shared/contract';
import { Problem, useAttempt, useProblemWords } from '../actions/attempt';
import { useDesk } from '../app/desk';
import { fill, useWords } from '../app/words';
import { words } from '../messages/thread';
import { Button, Dialog } from '../ui';

/** A letter that still waits is part of the answer and leaves with it. */
const holdsLetter = ({ cards = [] }: IItem): boolean =>
  cards.some(
    (card) =>
      card.kind === 'action' && card.action.kind === 'letter' && card.action.state === 'waiting',
  );

interface ITakeBackProps {
  turn: string;
  text: string;
  /** The words are gone, and the button with them: the keyboard needs another place. */
  onActed: () => void;
}

export function TakeBack(props: ITakeBackProps) {
  const { takeBack: t } = useWords(words);
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button
        type="button"
        className="take-back"
        aria-label={fill(t.offerOne, { text: props.text })}
        onClick={() => setAsking(true)}
      >
        {t.offer}
      </button>
      {asking ? <AskFirst {...props} onClose={() => setAsking(false)} /> : null}
    </>
  );
}

function AskFirst({ turn, text, onActed, onClose }: ITakeBackProps & { onClose: () => void }) {
  const { items, call, refresh } = useDesk();
  const { takeBack: t } = useWords(words);
  const explain = useProblemWords();
  const { busy, problem, attempt } = useAttempt();
  const going = items.filter((item) => item.turn === turn);
  const mine = going.filter(({ who }) => who === 'person');

  async function remove(): Promise<void> {
    const removed = await attempt(() => call('DELETE /turns/:id/words', { params: [turn] }));
    if (!removed) return;
    refresh();
    onClose();
    onActed();
  }
  return (
    <Dialog title={t.title} onClose={onClose}>
      <div className="taking-back">
        <blockquote>{mine.length > 0 ? mine.map((item) => item.text).join('\n') : text}</blockquote>
        <p>
          {mine.length > 1 ? `${fill(t.more, { count: mine.length })} ` : null}
          {t.text}
        </p>
        {going.some(holdsLetter) ? <p>{t.letter}</p> : null}
        <Problem text={problem ? explain(problem, { conflict: t.answering }) : undefined} />
        <div className="actions">
          <Button kind="danger" disabled={busy} onClick={() => void remove()}>
            {t.confirm}
          </Button>
          <Button kind="quiet" data-first="" onClick={onClose}>
            {t.keep}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
