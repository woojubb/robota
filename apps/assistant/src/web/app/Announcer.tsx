/** Reads to those who hear the page what came without their doing: each once, whatever screen is open. */
import { useEffect, useRef, useState } from 'react';

import { words } from '../messages/thread';
import { useTurnWords } from '../thread/TurnLine';
import { heldWords } from '../thread/Unsent';
import { useDesk } from './desk';
import { useWords } from './words';

/** The same words again are news only in an element of their own. */
function useAloud(): [said: { count: number; text: string }, say: (lines: string[]) => void] {
  const [said, setSaid] = useState({ count: 0, text: '' });
  const say = (lines: string[]) => {
    if (lines.length > 0) setSaid(({ count }) => ({ count: count + 1, text: lines.join('\n') }));
  };
  return [said, say];
}

function Aloud({ of, text }: { of: string | number; text: string }) {
  return (
    <div className="hidden-words" role="status">
      <p key={of}>{text}</p>
    </div>
  );
}

export function Announcer() {
  const { held } = useWords(words);
  const { items, unsent, turn } = useDesk();
  const last = items.at(-1)?.pos ?? 0;
  const upTo = useRef(last);
  const heldBefore = useRef<ReadonlySet<string>>(new Set());
  const [answers, sayAnswers] = useAloud();
  const [refusals, sayRefusals] = useAloud();

  useEffect(() => {
    const fresh = items.filter(({ pos, who }) => pos > upTo.current && who === 'assistant');
    upTo.current = Math.max(upTo.current, last);
    sayAnswers(fresh.map(({ text }) => text));
  }, [items, last]);
  useEffect(() => {
    const now = unsent.filter(({ state }) => state === 'held');
    const fresh = now.filter(({ id }) => !heldBefore.current.has(id));
    heldBefore.current = new Set(now.map(({ id }) => id));
    sayRefusals(fresh.map(({ why, text }) => `${heldWords(held, why)}: ${text}`));
  }, [unsent, held]);

  const stopped = turn && turn.state !== 'working' ? turn : undefined;
  const fate = useTurnWords(stopped);
  return (
    <>
      <Aloud of={answers.count} text={answers.text} />
      <Aloud of={refusals.count} text={refusals.text} />
      <Aloud of={stopped ? `${stopped.id} ${stopped.state}` : ''} text={fate} />
    </>
  );
}
