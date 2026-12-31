/** The next entries beside the conversation, with a way to all of them. */
import { useDesk } from '../app/desk';
import { SummaryPanel } from '../app/SummaryPanel';
import { useWords } from '../app/words';
import { words } from '../messages/agenda';
import { EntryTime } from './line';
import type { TAgendaPanel } from './panel';

import './agenda.css';

export function AgendaPanel({ panel }: { panel: TAgendaPanel }) {
  const desk = useDesk();
  const t = useWords(words);
  const { rows, times } = panel;
  return (
    <SummaryPanel name="agenda" title={t.title} link={t.all}>
      {rows.length === 0 ? <p>{t.emptyPanel}</p> : null}
      <ul className="agenda-line">
        {rows.map(({ entry, wall, left }) => (
          <li key={entry.id} data-left={left || undefined}>
            <EntryTime wall={wall} />
            <div className="agenda-what">
              <button type="button" onClick={() => desk.editEntry(entry)}>
                <bdi>{entry.title}</bdi>
              </button>
            </div>
            <span className="agenda-often">
              {wall && !entry.repeat ? times.day(wall.date) : times.often(entry, true)}
            </span>
          </li>
        ))}
      </ul>
    </SummaryPanel>
  );
}
