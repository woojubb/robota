/** An entry inside the conversation: what was kept, or what was just told and how the person answers. */
import { useState } from 'react';

import type { IEntryView, TCard, TReminderAnswer } from '../../shared/contract';
import { Problem, useAttempt, useProblemWords } from '../actions/attempt';
import { useDesk } from '../app/desk';
import { fill, useWords } from '../app/words';
import { words } from '../messages/agenda';
import { Button } from '../ui';
import { canReopen, nextMoment } from './groups';
import { useTimes, wallOf } from './times';

import './card.css';

type TEntryCard = Extract<TCard, { kind: 'entry' }>;

/** What was pressed on a card holds until the conversation brings the card again. */
function usePressed<T>(card: TEntryCard): [T | undefined, (pressed: T) => void] {
  const [last, setLast] = useState<{ card: TEntryCard; pressed: T }>();
  return [last?.card === card ? last.pressed : undefined, (pressed) => setLast({ card, pressed })];
}

export function EntryCard({ card }: { card: TEntryCard }) {
  return card.occurrence ? (
    <ToldEntry card={card} occurrence={card.occurrence} />
  ) : (
    <KeptEntry card={card} />
  );
}

/** Beside a reminder: what holds after an answer, and the buttons it still has. */
function ToldEntry({ card, occurrence }: { card: TEntryCard; occurrence: string }) {
  const desk = useDesk();
  const t = useWords(words);
  const explain = useProblemWords();
  const { busy, problem, attempt } = useAttempt();
  const times = useTimes();
  const [pressed, setPressed] = usePressed<{ entry: IEntryView; answer: TReminderAnswer }>(card);
  const entry = pressed?.entry ?? card.entry;
  // What was put off can still be done.
  const answers = pressed
    ? pressed.answer === 'done'
      ? []
      : (['done'] as const)
    : (card.answers ?? []);
  const speaksAgain =
    entry.state === 'open' &&
    entry.speaksAt !== undefined &&
    Date.parse(entry.speaksAt) > times.now &&
    !answers.some((one) => one !== 'done');
  // A repeating one comes again by itself; that is worth a word only once it was answered.
  const said = entry.state !== 'open' || answers.length === 0 || (speaksAgain && !entry.repeat);

  async function answer(given: TReminderAnswer): Promise<void> {
    const reply = await attempt(() =>
      desk.call('POST /occurrences/:id', { params: [occurrence], body: { answer: given } }),
    );
    if (!reply) return;
    setPressed({ entry: reply.entry, answer: given });
    desk.refresh();
  }
  return (
    <div className="entry-answers">
      {said || pressed ? <Outcome entry={entry} answered={pressed?.answer} /> : null}
      <div className="actions">
        {answers.map((one, index) => (
          <Button
            key={one}
            kind={index === 0 && !speaksAgain ? 'main' : 'plain'}
            disabled={busy}
            onClick={() => void answer(one)}
          >
            {t.card.answers[one]}
          </Button>
        ))}
      </div>
      <Problem
        text={
          problem
            ? explain(problem, { not_found: t.problems.not_found, past: t.problems.tooLate })
            : undefined
        }
      />
    </div>
  );
}

/** What became of a reminder: ended, or when it is said again. */
function Outcome({
  entry,
  answered,
}: {
  entry: IEntryView;
  answered?: TReminderAnswer | undefined;
}) {
  const { card } = useWords(words);
  const times = useTimes();
  const next =
    entry.speaksAt && Date.parse(entry.speaksAt) > times.now ? entry.speaksAt : undefined;
  const putOff = answered ? answered !== 'done' : !entry.repeat;
  let text = '';
  if (entry.state === 'gone') text = card.removed;
  else if (entry.state === 'done') text = card.finished;
  else if (next) text = fill(putOff ? card.again : card.next, { when: times.soon(next) });
  else if (answered === 'done') text = card.finished;
  return text ? (
    <p className="entry-outcome" role="status">
      {text}
    </p>
  ) : null;
}

/** What the assistant wrote into the agenda. Until its time it can be changed here. */
function KeptEntry({ card }: { card: TEntryCard }) {
  const desk = useDesk();
  const t = useWords(words);
  const times = useTimes();
  const explain = useProblemWords();
  const { busy, problem, attempt } = useAttempt();
  const [pressed, setPressed] = usePressed<IEntryView>(card);
  const entry = pressed ?? card.entry;
  const { id, state, title, date, time, repeat } = entry;
  const ends = state !== 'open';
  const at = nextMoment(entry, times.now) ?? entry.at;
  const wall = at ? wallOf(at, times.zone) : date ? { date, time: time ?? '' } : undefined;
  // A task waits for nothing but being done.
  const ahead = entry.kind === 'todo' || nextMoment(entry, times.now) !== undefined;

  async function put(work: () => Promise<{ entry: IEntryView }>): Promise<void> {
    const kept = await attempt(work);
    if (!kept) return;
    setPressed(kept.entry);
    desk.refresh();
  }
  return (
    <article className="pd-panel card entry-card" data-ended={ends || undefined} aria-label={title}>
      <p className="entry-at">
        {wall ? times.when(wall) : t.undated}
        {repeat ? <span>{times.often(entry)}</span> : null}
      </p>
      <p className="entry-what">
        <bdi>{title}</bdi>
      </p>
      {ends ? (
        <p className="entry-outcome" role="status">
          {state === 'gone' ? t.card.removed : t.card.finished}
        </p>
      ) : null}
      {!ends && ahead ? (
        <div className="actions">
          <Button disabled={busy} onClick={() => desk.editEntry(entry)}>
            {wall?.time ? t.card.change : t.card.setTime}
          </Button>
          {entry.kind === 'briefing' ? null : (
            <Button
              kind="quiet"
              disabled={busy}
              onClick={() => void put(() => desk.call('DELETE /agenda/:id', { params: [id] }))}
            >
              {t.card.remove}
            </Button>
          )}
        </div>
      ) : null}
      {ends && canReopen(entry, times.now) ? (
        <div className="actions">
          <Button
            disabled={busy}
            onClick={() =>
              void put(() =>
                desk.call('PATCH /agenda/:id', { params: [id], body: { state: 'open' } }),
              )
            }
          >
            {t.reopen}
          </Button>
        </div>
      ) : null}
      <Problem text={problem ? explain(problem, { not_found: t.problems.not_found }) : undefined} />
    </article>
  );
}
