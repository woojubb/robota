import { useId } from 'react';

import { LIMITS, type IDecisionBody } from '../../shared/contract';
import type { TFailure } from '../api';
import { useChatWords } from '../words';
import { Field, lengthOf, Problem } from '../ui/kit';
import type { TDraft } from './turn';

interface IMessageCardProps {
  agentName: string;
  /** The message as the visitor has it now. */
  draft: TDraft;
  sending?: boolean;
  failure?: TFailure;
  onEdit?: (draft: TDraft) => void;
  onDecide?: (decision: IDecisionBody) => void;
}

/**
 * The slip the agent filled in for its owner. Nothing leaves before the visitor presses send, and the
 * slip says who receives it.
 */
export function MessageCard(props: IMessageCardProps) {
  const { agentName, draft, sending, failure, onEdit, onDecide } = props;
  const { t } = useChatWords();
  const { name, contact, note } = draft;
  const over = lengthOf(note) - LIMITS.noteChars;
  // Without a way to answer, a message is of no use to the owner, and the server refuses it.
  const missing =
    note.trim() === ''
      ? t('chat.cardNeedsNote')
      : contact.trim() === ''
        ? t('chat.cardNeedsContact')
        : undefined;
  const sendable = !missing && over <= 0 && !sending;
  const id = useId();
  return (
    <form
      className="slip"
      onSubmit={(event) => {
        event.preventDefault();
        if (sendable) onDecide?.({ approve: true, name, contact, note });
      }}
    >
      <header>
        <h3>{t('chat.cardTitle')}</h3>
        <p>{t('chat.cardTo', { name: agentName })}</p>
      </header>
      <Field label={t('chat.cardName')}>
        {(props) => (
          <input
            {...props}
            value={name}
            maxLength={LIMITS.nameChars}
            autoComplete="name"
            disabled={sending}
            onChange={(event) => onEdit?.({ ...draft, name: event.target.value })}
          />
        )}
      </Field>
      <Field label={t('chat.cardContact')}>
        {(props) => (
          <input
            {...props}
            value={contact}
            placeholder={t('chat.cardContactHint')}
            maxLength={LIMITS.contactChars}
            disabled={sending}
            onChange={(event) => onEdit?.({ ...draft, contact: event.target.value })}
          />
        )}
      </Field>
      <Field
        label={t('chat.cardNote')}
        note={over > 0 && <span className="count over">{t('chat.over', { count: over })}</span>}
      >
        {(props) => (
          <textarea
            {...props}
            rows={4}
            value={note}
            disabled={sending}
            onChange={(event) => onEdit?.({ ...draft, note: event.target.value })}
          />
        )}
      </Field>
      {failure && <Problem failure={failure} />}
      <footer>
        <button
          type="submit"
          className="button"
          disabled={!sendable}
          aria-describedby={missing && id}
        >
          {t(sending ? 'chat.cardSending' : 'chat.cardSend')}
        </button>
        <button
          type="button"
          className="text-button"
          disabled={sending}
          onClick={() => onDecide?.({ approve: false })}
        >
          {t('chat.cardDecline')}
        </button>
        {missing && <p id={id}>{missing}</p>}
      </footer>
    </form>
  );
}

interface ILapsedCardProps {
  written: TDraft;
  onAskAgain: (text: string) => void;
}

/** The slip after it waited too long: nothing left, and what the visitor wrote is still there to use. */
export function LapsedCard({ written, onAskAgain }: ILapsedCardProps) {
  const { t } = useChatWords();
  const { name, contact, note } = written;
  const rows = [
    [t('chat.cardName'), name],
    [t('chat.cardContact'), contact],
    [t('chat.cardNote'), note],
  ] as const;
  const from = [name, contact].map((part) => part.trim()).filter(Boolean);
  const whole = t('chat.passOn', { note: note.trim(), from: from.join(', ') }).trim();
  // The longest message leaves no room for the words around it; the agent then asks who it is from.
  const again = lengthOf(whole) <= LIMITS.messageChars ? whole : note.trim();
  return (
    <section className="slip lapsed">
      <header>
        <h3>{t('chat.lapsedTitle')}</h3>
        <p>{t('chat.lapsedText')}</p>
      </header>
      <dl>
        {rows.map(
          ([label, value]) =>
            value.trim() !== '' && (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ),
        )}
      </dl>
      <footer>
        <button type="button" className="button" onClick={() => onAskAgain(again)}>
          {t('chat.askAgain')}
        </button>
      </footer>
    </section>
  );
}
