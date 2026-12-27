import { LIMITS } from '../../shared/contract';
import { useWords } from '../words';
import { Field, lengthOf } from '../ui/kit';

interface IEntryFieldsProps {
  title: string;
  text: string;
  disabled?: boolean;
  // Only the edited field is current. The other field may already have changed in the draft.
  onChange?: (change: { title: string } | { text: string }) => void;
}

export const entryFits = ({ title, text }: { title: string; text: string }) =>
  title.trim() !== '' &&
  text.trim() !== '' &&
  lengthOf(title) <= LIMITS.knowledgeTitleChars &&
  lengthOf(text) <= LIMITS.knowledgeChars;

/** One piece of knowledge: what it is called and what it says. */
export function EntryFields({ title, text, disabled, onChange }: IEntryFieldsProps) {
  const { t } = useWords();
  const over = lengthOf(text) - LIMITS.knowledgeChars;
  return (
    <>
      <Field label={t('knowledge.entryTitle')}>
        {(props) => (
          <input
            {...props}
            className="input"
            value={title}
            placeholder={t('knowledge.titlePlaceholder')}
            maxLength={LIMITS.knowledgeTitleChars}
            disabled={disabled}
            onChange={(event) => onChange?.({ title: event.target.value })}
          />
        )}
      </Field>
      <Field
        label={t('knowledge.entryText')}
        note={
          over > 0 && <span className="count over">{t('knowledge.over', { count: over })}</span>
        }
      >
        {(props) => (
          <textarea
            {...props}
            className="input entry-text"
            value={text}
            placeholder={t('knowledge.textPlaceholder')}
            disabled={disabled}
            onChange={(event) => onChange?.({ text: event.target.value })}
          />
        )}
      </Field>
    </>
  );
}
