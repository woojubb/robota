/** The next entries beside the conversation, with a way to all of them. */
import { useDesk } from '../app/desk';
import { SummaryPanel } from '../app/SummaryPanel';
import { useWords } from '../app/words';
import { words } from '../messages/agenda';
import { groupOpen } from './groups';
import { EntryTime } from './line';
import { useTimes } from './times';

import './agenda.css';

const SHOWN = 6;

export function AgendaPanel() {
  const desk = useDesk();
  const t = useWords(words);
  const times = useTimes();
  const next = groupOpen(desk.entries, times.now, times.zone)
    .flatMap(({ kind, entries }) => entries.map((placed) => ({ ...placed, left: kind === 'left' })))
    .slice(0, SHOWN);
  return (
    <SummaryPanel name="agenda" title={t.title} link={t.all}>
      {next.length === 0 ? <p>{t.emptyPanel}</p> : null}
      <ul className="agenda-line">
        {next.map(({ entry, wall, left }) => (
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
