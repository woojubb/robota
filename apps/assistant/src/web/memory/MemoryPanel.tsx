/** What was remembered last, beside the conversation, with a way to all of it. */
import { useId } from 'react';

import { useDesk } from '../app/desk';
import { useWords } from '../app/words';
import { Icon } from '../ui';
import { words } from '../messages/memory';
import { Origin, useSentence } from './Fact';

import './memory.css';

const SHOWN = 5;

export function MemoryPanel() {
  const { memories } = useDesk();
  const t = useWords(words);
  const sentence = useSentence();
  const heading = useId();
  const latest = [...memories]
    .sort((one, other) => Date.parse(other.at) - Date.parse(one.at))
    .slice(0, SHOWN);
  return (
    <section className="memory-panel" aria-labelledby={heading} data-place="" tabIndex={-1}>
      <header>
        <h2 id={heading}>
          <Icon name="memory" />
          {t.title}
        </h2>
        <a href="/app/memory">{t.all}</a>
      </header>
      {latest.length === 0 ? <p className="memory-note">{t.emptyPanel}</p> : null}
      <ul>
        {latest.map((memory) => (
          <li className="fact" key={memory.id}>
            <p>
              <bdi>{sentence(memory)}</bdi>
            </p>
            <Origin memory={memory} />
          </li>
        ))}
      </ul>
    </section>
  );
}
