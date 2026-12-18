import { useState } from 'react';

import { LIMITS, type IDecisionBody, type ITurnView } from '../../shared/contract';
import type { TFailure } from '../api';
import { useChatWords } from '../words';
import { Field, lengthOf, Problem } from '../ui/kit';

interface IMessageCardProps {
  agentName: string;
  draft: NonNullable<ITurnView['draft']>;
  sending?: boolean;
  failure?: TFailure;
  onDecide?: (decision: IDecisionBody) => void;
}

/**
 * The slip the agent filled in for its owner. Nothing leaves before the visitor presses send, and the
 * slip says who receives it.
 */
export function MessageCard({ agentName, draft, sending, failure, onDecide }: IMessageCardProps) {
  const { t } = useChatWords();
  const [name, setName] = useState(draft.name);
  const [contact, setContact] = useState(draft.contact);
  const [note, setNote] = useState(draft.note);
  const over = lengthOf(note) - LIMITS.noteChars;
  // Without a way to answer, a message is of no use to the owner, and the server refuses it.
  const sendable = contact.trim() !== '' && note.trim() !== '' && over <= 0 && !sending;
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
            onChange={(event) => setName(event.target.value)}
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
            onChange={(event) => setContact(event.target.value)}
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
            onChange={(event) => setNote(event.target.value)}
          />
        )}
      </Field>
      {failure && <Problem failure={failure} />}
      <footer>
        <button type="submit" className="button" disabled={!sendable}>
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
      </footer>
    </form>
  );
}
