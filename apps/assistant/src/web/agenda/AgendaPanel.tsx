/** The next entries beside the conversation, with a way to all of them. */
import { useId } from 'react';

import { useDesk } from '../app/desk';
import { useWords } from '../app/words';
import { Icon } from '../ui';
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
  const heading = useId();
  const next = groupOpen(desk.entries, times.now, times.zone)
    .flatMap(({ kind, entries }) => entries.map((placed) => ({ ...placed, left: kind === 'left' })))
    .slice(0, SHOWN);
  return (
    <section className="agenda-panel" aria-labelledby={heading} data-place="" tabIndex={-1}>
      <header>
        <h2 id={heading}>
          <Icon name="agenda" />
          {t.title}
        </h2>
        <a href="/app/agenda">{t.all}</a>
      </header>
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
    </section>
  );
}
