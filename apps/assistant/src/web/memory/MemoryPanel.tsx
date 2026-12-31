/** What was remembered last, beside the conversation, with a way to all of it. */
import { useDesk } from '../app/desk';
import { SummaryPanel } from '../app/SummaryPanel';
import { useWords } from '../app/words';
import { words } from '../messages/memory';
import { Origin, useSentence } from './Fact';

import './memory.css';

const SHOWN = 5;

export function MemoryPanel() {
  const { memories } = useDesk();
  const t = useWords(words);
  const sentence = useSentence();
  const latest = [...memories]
    .sort((one, other) => Date.parse(other.at) - Date.parse(one.at))
    .slice(0, SHOWN);
  return (
    <SummaryPanel name="memory" title={t.title} link={t.all}>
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
    </SummaryPanel>
  );
}
