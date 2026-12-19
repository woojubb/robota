/** Reads new words of the assistant to those who hear the page: each once, whatever screen is open. */
import { useEffect, useRef, useState } from 'react';

import { useTurnWords } from '../thread/TurnLine';
import { useDesk } from './desk';

export function Announcer() {
  const { items, turn } = useDesk();
  const last = items.at(-1)?.pos ?? 0;
  const said = useRef(last);
  const [words, setWords] = useState('');
  useEffect(() => {
    const fresh = items.filter(({ pos, who }) => pos > said.current && who === 'assistant');
    said.current = Math.max(said.current, last);
    if (fresh.length > 0) setWords(fresh.map(({ text }) => text).join('\n'));
  }, [items, last]);
  const stopped = turn && turn.state !== 'working' ? turn : undefined;
  const fate = useTurnWords(stopped);
  return (
    <>
      <div className="hidden-words" role="status">
        {words}
      </div>
      <div className="hidden-words" role="status">
        {fate}
      </div>
    </>
  );
}
