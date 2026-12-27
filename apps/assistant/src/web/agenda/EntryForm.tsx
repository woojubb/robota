/** The form of an entry: what kind, what it is, when, how often, and how long before it is said. */
import { codePoints, oneLine } from '@robota-sdk/service-kit/web';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';

import { LIMITS } from '../../shared/contract';
import type { IEntryInput, IEntryView } from '../../shared/contract';
import { Problem, useAttempt, useProblemWords, type TProblem } from '../actions/attempt';
import { useDesk } from '../app/desk';
import { fill, useLocale, useWords } from '../app/words';
import { words } from '../messages/agenda';
import { Choice, Select } from '../settings/controls';
import { Button, TextField } from '../ui';
import {
  changeOf,
  draftOf,
  inputOf,
  isPast,
  missing,
  movedTo,
  passed,
  refused,
  speaks,
  turnedInto,
  type IDraft,
  type TEvery,
  type TField,
} from './draft';
import { useTimes, wallOf, weekdayName } from './times';

const KINDS = ['remind', 'appointment', 'look', 'todo'] as const;
const EVERY = ['once', 'day', 'weekday', 'week', 'month', 'year'] as const;
const WEEK = [1, 2, 3, 4, 5, 6, 7];
const LEADS = [0, 10, 30, 60, 120, 1_440];

type TWrong = { field: TField; text: string } | undefined;

export function EntryForm({
  entry,
  onClose,
  children,
}: {
  entry: IEntryView | Partial<IEntryInput>;
  onClose: () => void;
  /** More buttons beside saving. */
  children?: ReactNode;
}) {
  const desk = useDesk();
  const t = useWords(words);
  const times = useTimes();
  const explain = useProblemWords();
  const { busy, attempt } = useAttempt();
  const [before] = useState(() => draftOf(entry, times.now, times.zone));
  const [draft, setDraft] = useState(before);
  // An entire message can become a draft. Let the person choose what to keep.
  const tooLong = codePoints(oneLine(draft.title)) > LIMITS.titleChars;
  const shorten = fill(t.problems.shorten, { limit: LIMITS.titleChars });
  // A task that becomes something else needs a day to begin with.
  const dated = before.date ? before : { ...before, date: wallOf(times.now, times.zone).date };
  const [wrong, setWrong] = useState<TWrong>();
  const form = useRef<HTMLFormElement>(null);
  const set = (change: Partial<IDraft>) => {
    setDraft((old) => ({ ...old, ...change }));
    setWrong(undefined);
  };

  function say(found: TWrong): void {
    setWrong(found);
    if (found) form.current?.querySelector<HTMLElement>(`[name="${found.field}"]`)?.focus();
  }
  function problemOf(found: ReturnType<typeof refused>, code: TProblem): TWrong {
    const limit = found.words === 'fullLooks' ? LIMITS.repeatingLooks : LIMITS.entries;
    const { invalid, not_found } = t.problems;
    return {
      field: found.field,
      text: found.words
        ? fill(t.problems[found.words], { limit })
        : explain(code, { invalid, not_found }),
    };
  }

  async function save(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (tooLong) return say({ field: 'title', text: shorten });
    const now = Date.now();
    const lacking = missing(draft);
    const change = 'id' in entry ? changeOf(before, draft) : inputOf(draft);
    if (lacking) return say({ field: lacking.field, text: t.problems[lacking.words] });
    if (Object.keys(change).length === 0) return onClose();
    const moved = change.date !== undefined || change.time !== undefined;
    const once = draft.kind === 'todo' || draft.every === 'once';
    if (moved && once && isPast(draft, now, times.zone))
      return say(problemOf(passed(draft, now, times.zone), 'past'));
    const saved = await attempt(
      () =>
        'id' in entry
          ? desk.call('PATCH /agenda/:id', { params: [entry.id], body: change })
          : desk.call('POST /agenda', { body: inputOf(draft) }),
      (code) => {
        const found = refused(code, draft, { now, zone: times.zone, entries: desk.entries });
        say(problemOf(found, code));
      },
    );
    if (!saved) return;
    desk.refresh();
    onClose();
  }
  const at = (field: TField) => (wrong?.field === field ? { wrong: wrong.text } : {});

  return (
    <form className="entry-form" ref={form} noValidate onSubmit={(event) => void save(event)}>
      <Choice
        label={t.form.kind}
        options={KINDS.map((value) => ({ value, text: t.form.kinds[value] }))}
        value={draft.kind}
        onChange={(kind) => set(turnedInto(draft, kind, dated))}
      />
      <TextField
        label={t.form.title}
        name="title"
        value={draft.title}
        autoComplete="off"
        data-first=""
        onChange={(event) => set({ title: event.target.value })}
        {...(tooLong ? { wrong: shorten } : at('title'))}
      />
      {draft.kind === 'todo' ? (
        <TextField
          label={t.form.taskDate}
          name="date"
          type="date"
          value={draft.date}
          onChange={(event) => set({ date: event.target.value })}
          {...at('date')}
        />
      ) : (
        <WhenFields draft={draft} set={set} at={at} />
      )}
      <SpokenAt draft={draft} />
      <Problem text={wrong?.field === 'form' ? wrong.text : undefined} />
      <div className="actions">
        <Button type="submit" kind="main" disabled={busy}>
          {t.form.save}
        </Button>
        <Button kind="quiet" onClick={onClose}>
          {t.form.cancel}
        </Button>
        {children}
      </div>
    </form>
  );
}

function WhenFields({
  draft,
  set,
  at,
}: {
  draft: IDraft;
  set: (change: Partial<IDraft>) => void;
  at: (field: TField) => { wrong?: string };
}) {
  const t = useWords(words);
  return (
    <>
      <div className="entry-when">
        <TextField
          label={t.form.date}
          name="date"
          type="date"
          value={draft.date}
          onChange={(event) => set(movedTo(draft, event.target.value))}
          {...at('date')}
        />
        <TextField
          label={t.form.time}
          name="time"
          type="time"
          value={draft.time}
          onChange={(event) => set({ time: event.target.value })}
          {...at('time')}
        />
        <div>
          <Select
            label={t.form.repeat}
            name="repeat"
            value={draft.every}
            onChange={(event) => set({ every: event.target.value as TEvery })}
          >
            {EVERY.map((every) => (
              <option key={every} value={every}>
                {t.form.repeats[every]}
              </option>
            ))}
          </Select>
          <Problem text={at('repeat').wrong} />
        </div>
        {draft.kind === 'appointment' ? <Lead draft={draft} set={set} /> : null}
      </div>
      {draft.every === 'week' ? (
        <Weekdays draft={draft} set={set} wrong={at('days').wrong} />
      ) : null}
    </>
  );
}

function Weekdays({
  draft,
  set,
  wrong,
}: {
  draft: IDraft;
  set: (change: Partial<IDraft>) => void;
  wrong?: string | undefined;
}) {
  const t = useWords(words);
  const locale = useLocale();
  const turn = (day: number) =>
    set({
      days: draft.days.includes(day)
        ? draft.days.filter((one) => one !== day)
        : [...draft.days, day].sort(),
    });
  return (
    <fieldset className="choice">
      <legend>{t.form.days}</legend>
      <div className="choice-options">
        {WEEK.map((day) => (
          <label key={day}>
            <input
              type="checkbox"
              name="days"
              checked={draft.days.includes(day)}
              onChange={() => turn(day)}
            />
            <span>{weekdayName(day, locale)}</span>
          </label>
        ))}
      </div>
      <Problem text={wrong} />
    </fieldset>
  );
}

function Lead({ draft, set }: { draft: IDraft; set: (change: Partial<IDraft>) => void }) {
  const { lead } = useWords(words).form;
  const { before } = useTimes();
  const offered = [...new Set([...LEADS, draft.lead])].sort((one, other) => one - other);
  return (
    <Select
      label={lead}
      name="lead"
      value={draft.lead}
      onChange={(event) => set({ lead: Number(event.target.value) })}
    >
      {offered.map((minutes) => (
        <option key={minutes} value={minutes}>
          {before(minutes)}
        </option>
      ))}
    </Select>
  );
}

/** The sentence under the form: what will happen with what stands in it now. */
function SpokenAt({ draft }: { draft: IDraft }) {
  const { form } = useWords(words);
  const times = useTimes();
  const at = speaks(draft, times.now, times.zone);
  const notes = {
    remind: form.remindNote,
    appointment: draft.lead > 0 ? form.appointmentNote : form.remindNote,
    look: form.lookNote,
    todo: form.todoNote,
  };
  let text = '';
  if (draft.kind === 'todo') text = form.todoNote;
  else if (at === 'shortly') text = form.lateNote;
  else if (at === 'never') text = form.tooLateNote;
  else if (at) text = fill(notes[draft.kind], { when: times.when(at) });
  return (
    <p className="entry-note" role="status">
      {text}
    </p>
  );
}
