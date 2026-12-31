/** What is to come, day by day along the dashed line of time, and what can still be taken back. */
import { Action } from '@robota-sdk/product-design';
import type { IEntryView } from '../../shared/contract';
import { Problem, useAttempt, useProblemWords, type IAttempt } from '../actions/attempt';
import { useDesk } from '../app/desk';
import { fill, useWords } from '../app/words';
import { words } from '../messages/agenda';
import { Button, Icon } from '../ui';
import { endedLately, groupOpen, type IPlaced, type TGroup } from './groups';
import { EntryTime } from './line';
import { useTimes, type ITimes } from './times';

import './agenda.css';

export function AgendaScreen() {
  const desk = useDesk();
  const t = useWords(words);
  const times = useTimes();
  const explain = useProblemWords();
  const tried = useAttempt();
  const groups = groupOpen(desk.entries, times.now, times.zone);
  const ended = endedLately(desk.entries, times.now);

  async function put(entry: IEntryView, state: 'open' | 'done'): Promise<void> {
    const kept = await tried.attempt(() =>
      desk.call('PATCH /agenda/:id', { params: [entry.id], body: { state } }),
    );
    if (kept) desk.refresh();
  }
  return (
    <div className="agenda-screen" data-empty={groups.length === 0 || undefined}>
      <div className="agenda-intro">
        {groups.length === 0 ? <Icon name="agenda" /> : null}
        <p>{groups.length > 0 ? t.intro : t.empty}</p>
        <Action
          variant="primary"
          size="lg"
          icon={<Icon name="calendar" />}
          onClick={() => desk.editEntry({})}
          label={t.add}
        />
      </div>
      <Problem
        text={
          tried.problem
            ? explain(tried.problem, {
                not_found: t.problems.not_found,
                past: t.problems.pastDate,
                full: t.problems.invalid,
              })
            : undefined
        }
      />
      <div className="agenda-line">
        {groups.map((group) => (
          <Group
            key={group.kind === 'day' ? group.date : group.kind}
            group={group}
            times={times}
            busy={tried.busy}
            onDone={(entry) => void put(entry, 'done')}
          />
        ))}
      </div>
      {ended.length > 0 ? (
        <Ended entries={ended} tried={tried} onReopen={(entry) => void put(entry, 'open')} />
      ) : null}
    </div>
  );
}

function Group({
  group,
  times,
  busy,
  onDone,
}: {
  group: TGroup;
  times: ITimes;
  busy: boolean;
  onDone: (entry: IEntryView) => void;
}) {
  const t = useWords(words);
  const name = {
    left: () => t.past,
    undated: () => t.undated,
    day: () => times.day(group.kind === 'day' ? group.date : ''),
  }[group.kind]();
  return (
    <section data-kind={group.kind} aria-label={name} data-place="" tabIndex={-1}>
      <h2>{name}</h2>
      <ul>
        {group.entries.map((placed) => (
          <Row
            key={placed.entry.id}
            placed={placed}
            left={group.kind === 'left'}
            often={
              group.kind === 'left' && placed.wall
                ? times.day(placed.wall.date)
                : times.often(placed.entry)
            }
            {...(group.kind === 'day' ? {} : { onDone, busy })}
          />
        ))}
      </ul>
    </section>
  );
}

function Row({
  placed: { entry, wall },
  left,
  often,
  busy,
  onDone,
}: {
  placed: IPlaced;
  left: boolean;
  often: string;
  busy?: boolean;
  /** Given where an entry waits for nothing but being finished. */
  onDone?: (entry: IEntryView) => void;
}) {
  const desk = useDesk();
  const t = useWords(words);
  return (
    <li data-left={left || undefined}>
      <EntryTime wall={wall} />
      <div className="agenda-what">
        <button type="button" onClick={() => desk.editEntry(entry)}>
          <bdi>{entry.title}</bdi>
        </button>
        <Ahead entry={entry} />
      </div>
      <span className="agenda-often">{often}</span>
      {onDone && !entry.repeat ? (
        <Button
          kind="quiet"
          disabled={busy}
          aria-label={fill(t.finishOne, { title: entry.title })}
          onClick={() => onDone(entry)}
        >
          {t.finish}
        </Button>
      ) : null}
    </li>
  );
}

/** When the assistant speaks of it before its time, or again after it was put off. */
function Ahead({ entry }: { entry: IEntryView }) {
  const t = useWords(words);
  const times = useTimes();
  const { at, speaksAt, kind } = entry;
  if (!at || !speaksAt || speaksAt === at || Date.parse(speaksAt) <= times.now) return null;
  const early = kind === 'appointment' && Date.parse(speaksAt) < Date.parse(at);
  return <small>{fill(early ? t.speaks : t.card.again, { when: times.soon(speaksAt) })}</small>;
}

function Ended({
  entries,
  tried,
  onReopen,
}: {
  entries: IEntryView[];
  tried: IAttempt;
  onReopen: (entry: IEntryView) => void;
}) {
  const t = useWords(words);
  return (
    <section className="agenda-ended" aria-label={t.ended} data-place="" tabIndex={-1}>
      <h2>{t.ended}</h2>
      <p>{t.endedNote}</p>
      <ul>
        {entries.map((entry) => (
          <li key={entry.id}>
            <span>
              <bdi>{entry.title}</bdi>
            </span>
            <small>{entry.state === 'gone' ? t.gone : t.done}</small>
            <Button
              kind="quiet"
              disabled={tried.busy}
              aria-label={fill(t.reopenOne, { title: entry.title })}
              onClick={() => onReopen(entry)}
            >
              {t.reopen}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
