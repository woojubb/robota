/** A mail that waits: to whom and the exact words, to send, change or leave; later, what became of it. */
import { looksLikeAddress } from '@robota-sdk/service-kit/web';
import { useId, useState, type ReactNode } from 'react';

import { LIMITS } from '../../shared/contract';
import type { IActionView, ILetter } from '../../shared/contract';
import { useTimes } from '../agenda/times';
import { useDesk } from '../app/desk';
import { dateOf, nextDay } from '../app/times';
import { fill, useWords } from '../app/words';
import { words } from '../messages/actions';
import { Button, TextArea, TextField } from '../ui';
import { Problem, useAttempt, useProblemWords } from './attempt';
import { useDecision } from './decide';

type TShownLetter = NonNullable<IActionView['letter']>;
interface ILetterCardProps {
  action: IActionView;
  letter: TShownLetter;
  onDecided: (action: IActionView) => void;
}

const exact = ({ to, subject, body }: ILetter): ILetter => ({ to, subject, body });
const differs = (one: ILetter, other: ILetter): boolean =>
  one.to !== other.to || one.subject !== other.subject || one.body !== other.body;

export function LetterCard(props: ILetterCardProps) {
  return props.action.state === 'waiting' ? (
    <WaitingLetter {...props} />
  ) : (
    <EndedLetter {...props} />
  );
}

function useFieldProblem(letter: ILetter): { field: keyof ILetter; text: string } | undefined {
  const { problems } = useWords(words);
  if (!looksLikeAddress(letter.to.trim())) return { field: 'to', text: problems.address };
  if (!letter.subject.trim()) return { field: 'subject', text: problems.subject };
  return letter.body.trim() ? undefined : { field: 'body', text: problems.body };
}

function WaitingLetter({ action, letter, onDecided }: ILetterCardProps) {
  const { profile } = useDesk();
  const t = useWords(words);
  const times = useTimes();
  const explain = useProblemWords();
  const heading = useId();
  const { busy, problem, decide } = useDecision(action, onDecided);
  const [draft, setDraft] = useState(() => exact(letter));
  const [editing, setEditing] = useState(false);
  const [checked, setChecked] = useState(false);
  const lacking = useFieldProblem(draft);

  function send(): void {
    setChecked(true);
    if (lacking) return setEditing(true);
    const changed = differs(draft, exact(letter));
    void decide({ approve: true, ...(changed ? { letter: draft } : {}) });
  }
  const mark =
    letter.unfamiliar && draft.to === letter.to ? (
      <p className="action-mark">{t.letter.unfamiliar}</p>
    ) : null;
  const { offline, invalid, conflict } = t.problems;
  const when = times.soon(nextDay(times.now));
  const service_daily_limit = fill(t.problems.service_daily_limit, { when });
  const person_daily_limit = fill(t.problems.person_daily_limit, {
    day: LIMITS.lettersPerDay,
    first: LIMITS.lettersFirstDay,
  });
  return (
    <section className="pd-panel card action-card" data-asks="" aria-labelledby={heading}>
      <h3 id={heading}>{t.letter.asks}</h3>
      {editing ? (
        <LetterFields
          draft={draft}
          onChange={setDraft}
          wrong={checked ? lacking : undefined}
          mark={mark}
        />
      ) : (
        <LetterWords letter={draft} mark={mark} />
      )}
      <Problem
        text={
          problem
            ? explain(problem, {
                offline,
                invalid,
                conflict,
                person_daily_limit,
                service_daily_limit,
              })
            : undefined
        }
      />
      <div className="actions">
        <Button kind="now" disabled={busy} onClick={send}>
          {t.letter.send}
        </Button>
        {editing ? (
          <Button
            disabled={busy}
            onClick={() => {
              setDraft(exact(letter));
              setEditing(false);
            }}
          >
            {t.letter.original}
          </Button>
        ) : (
          <Button disabled={busy} onClick={() => setEditing(true)}>
            {t.letter.edit}
          </Button>
        )}
        <Button kind="quiet" disabled={busy} onClick={() => void decide({ approve: false })}>
          {t.letter.decline}
        </Button>
      </div>
      <p className="action-until">
        {profile.callMe ? t.letter.fromNote : t.letter.fromNoteUnnamed}{' '}
        {fill(t.letter.until, { date: times.date(dateOf(action.expiresAt, times.zone)) })}
      </p>
    </section>
  );
}

/** In whose name it goes out. */
function Sender() {
  const { callMe: name, email } = useDesk().profile;
  const { letter: t } = useWords(words);
  return (
    <>
      <dt>{t.from}</dt>
      <dd>
        <bdi>{name ? fill(t.fromNamed, { name, email }) : email}</bdi>
      </dd>
    </>
  );
}

function LetterWords({ letter, mark }: { letter: ILetter; mark: ReactNode }) {
  const t = useWords(words);
  return (
    <>
      <dl>
        <Sender />
        <dt>{t.letter.to}</dt>
        <dd>
          <bdi>{letter.to}</bdi>
        </dd>
        <dt>{t.letter.subject}</dt>
        <dd>
          <bdi>{letter.subject}</bdi>
        </dd>
      </dl>
      {mark}
      <p className="action-words">{letter.body}</p>
    </>
  );
}

function LetterFields({
  draft,
  onChange,
  wrong,
  mark,
}: {
  draft: ILetter;
  onChange: (letter: ILetter) => void;
  wrong: { field: keyof ILetter; text: string } | undefined;
  mark: ReactNode;
}) {
  const t = useWords(words);
  const at = (field: keyof ILetter) => (wrong?.field === field ? { wrong: wrong.text } : {});
  return (
    <div className="action-fields">
      <dl>
        <Sender />
      </dl>
      <TextField
        label={t.letter.to}
        type="email"
        autoComplete="off"
        value={draft.to}
        onChange={(event) => onChange({ ...draft, to: event.target.value.trim() })}
        {...at('to')}
      />
      {mark}
      <TextField
        label={t.letter.subject}
        value={draft.subject}
        maxLength={LIMITS.letterSubjectChars}
        onChange={(event) => onChange({ ...draft, subject: event.target.value })}
        {...at('subject')}
      />
      <TextArea
        label={t.letter.body}
        rows={7}
        autoFocus
        value={draft.body}
        maxLength={LIMITS.letterChars}
        onChange={(event) => onChange({ ...draft, body: event.target.value })}
        {...at('body')}
      />
    </div>
  );
}

function EndedLetter({ action, letter }: ILetterCardProps) {
  const t = useWords(words);
  const state = action.state as keyof typeof t.letter.states;
  const went = state === 'done' || state === 'unknown';
  return (
    <section className="pd-panel card action-card" aria-label={t.letter.states[state]}>
      <p className="action-state" role="status">
        {t.letter.states[state]}
      </p>
      <dl>
        <dt>{t.letter.to}</dt>
        <dd>
          <bdi>{letter.to}</bdi>
        </dd>
        <dt>{t.letter.subject}</dt>
        <dd>
          <bdi>{letter.subject}</bdi>
        </dd>
      </dl>
      <details>
        <summary>{went ? t.letter.words : t.letter.wordsUnsent}</summary>
        <p className="action-words">{letter.body}</p>
      </details>
      {state === 'done' || state === 'doing' ? null : <WriteAgain letter={letter} />}
    </section>
  );
}

/** A card that ended stays as it is; the assistant is asked for a new one with the same words. */
function WriteAgain({ letter }: { letter: ILetter }) {
  const desk = useDesk();
  const t = useWords(words);
  const explain = useProblemWords();
  const { busy, problem, attempt } = useAttempt();
  const [message] = useState(() => {
    const whole = fill(t.letter.ask, { ...exact(letter) });
    return {
      id: `letter-${crypto.randomUUID()}`,
      text:
        whole.length <= LIMITS.messageChars ? whole : fill(t.letter.askShort, exactShort(letter)),
    };
  });
  const [asked, setAsked] = useState(false);
  async function ask(): Promise<void> {
    const sent = await attempt(() =>
      desk.call('POST /messages', { body: { ...message, at: new Date().toISOString() } }),
    );
    if (!sent) return;
    setAsked(true);
    desk.refresh();
  }
  if (asked)
    return (
      <p className="action-until" role="status">
        {t.letter.againSent}
      </p>
    );
  return (
    <>
      <Problem text={problem ? explain(problem) : undefined} />
      <div className="actions">
        <Button disabled={busy} onClick={() => void ask()}>
          {t.letter.again}
        </Button>
      </div>
    </>
  );
}

const exactShort = ({ to, subject }: ILetter) => ({ to, subject });
