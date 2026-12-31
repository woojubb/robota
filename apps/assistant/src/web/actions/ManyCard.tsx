/** Several entries or memories at once: their titles, to delete or change them or to leave them. */
import { Fragment, useId, useState } from 'react';

import type { IActionView, IEntryInput } from '../../shared/contract';
import { useTimes } from '../agenda/times';
import { longDate, longTime } from '../app/times';
import { fill, useLocale, useWords } from '../app/words';
import { words as agendaWords } from '../messages/agenda';
import { words } from '../messages/actions';
import { Button } from '../ui';
import { Problem, useProblemWords } from './attempt';
import { useDecision } from './decide';

/** Titles shown before the person asks for the rest. */
const SHOWN = 6;

export function ManyCard({
  action,
  many,
  onDecided,
}: {
  action: IActionView;
  many: NonNullable<IActionView['many']>;
  onDecided: (action: IActionView) => void;
}) {
  const { many: t, problems } = useWords(words);
  const explain = useProblemWords();
  const heading = useId();
  const { busy, problem, decide } = useDecision(action, onDecided);
  const waits = action.state === 'waiting';
  const title = waits
    ? fill(t[many.what][many.does], { n: many.titles.length })
    : action.state === 'done'
      ? t.states[many.does]
      : t.states[action.state as Exclude<typeof action.state, 'waiting' | 'done'>];
  return (
    <section
      className="pd-panel card action-card"
      {...(waits ? { 'data-asks': '' } : {})}
      aria-labelledby={heading}
    >
      <h3 id={heading}>{title}</h3>
      <Titles titles={many.titles} />
      {many.change ? <Becomes change={many.change} /> : null}
      <Problem text={problem ? explain(problem, { conflict: problems.conflict }) : undefined} />
      {waits ? (
        <div className="actions">
          <Button kind="now" disabled={busy} onClick={() => void decide({ approve: true })}>
            {t[many.does]}
          </Button>
          <Button kind="quiet" disabled={busy} onClick={() => void decide({ approve: false })}>
            {t.keep}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/** In words when it can be read, else as it is: nothing that will change may be left out. */
function inWords(value: string | undefined, say: (value: string) => string): string | undefined {
  try {
    return value && say(value);
  } catch {
    // allow-fallback: a date or time that is none is refused later; here the person sees it as it came.
    return value;
  }
}

/** What every one of them will be, so that nobody agrees to a change unseen. */
function Becomes({ change }: { change: Partial<IEntryInput> & { done?: boolean } }) {
  const { many: t } = useWords(words);
  const { kinds } = useWords(agendaWords).form;
  const times = useTimes();
  const locale = useLocale();
  const { kind, title, date, time, repeat, leadMinutes, done } = change;
  const said: [keyof typeof t.fields, string | undefined][] = [
    ['kind', kind && kinds[kind]],
    ['title', title],
    ['date', inWords(date, (day) => longDate(day, locale))],
    ['time', inWords(time, (clock) => longTime(clock, locale))],
    ['repeat', repeat === undefined ? undefined : times.often({ kind: 'remind', repeat }, true)],
    ['leadMinutes', typeof leadMinutes === 'number' ? times.before(leadMinutes) : undefined],
    ['done', done === undefined ? undefined : done ? t.done : t.notDone],
  ];
  return (
    <div className="action-becomes">
      <p>{t.becomes}</p>
      <dl>
        {said.map(([field, value]) =>
          value ? (
            <Fragment key={field}>
              <dt>{t.fields[field]}</dt>
              <dd>{value}</dd>
            </Fragment>
          ) : null,
        )}
      </dl>
    </div>
  );
}

function Titles({ titles }: { titles: readonly string[] }) {
  const { many: t } = useWords(words);
  const [all, setAll] = useState(titles.length <= SHOWN + 1);
  const shown = all ? titles : titles.slice(0, SHOWN);
  return (
    <>
      <ul>
        {shown.map((title, index) => (
          <li key={index}>
            <bdi>{title}</bdi>
          </li>
        ))}
      </ul>
      {all ? null : (
        <Button kind="quiet" onClick={() => setAll(true)}>
          {fill(t.more, { n: titles.length - SHOWN })}
        </Button>
      )}
    </>
  );
}
