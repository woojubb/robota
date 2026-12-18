import { useState } from 'react';

import { staticPath } from '../../../shared/static-pages';
import type { TFailure } from '../../api';
import { useWords } from '../../words';
import { Field, Problem } from '../../ui/kit';
import { Link } from '../Link';

interface ITypedConfirmationProps {
  title: string;
  /** Exactly what is erased. */
  text: string;
  prompt: string;
  expected: string;
  action: string;
  pending: boolean;
  failure?: TFailure;
  onConfirm: () => void;
}

const same = (typed: string, expected: string) =>
  typed.trim().normalize('NFC').toLowerCase() === expected.trim().normalize('NFC').toLowerCase();

/** For what cannot be brought back: it says what goes, and works only after its name is typed. */
export function TypedConfirmation(props: ITypedConfirmationProps) {
  const { title, text, prompt, expected, action, pending, failure, onConfirm } = props;
  const { t, locale } = useWords();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const confirmed = same(typed, expected);
  return (
    <section className="erase">
      <h2>{title}</h2>
      <p>{text}</p>
      <p className="aside">
        {t('agent.deleteCopies')}{' '}
        <Link href={staticPath('privacy', locale)}>{t('agent.deleteCopiesLink')}</Link>
      </p>
      {open ? (
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault();
            if (confirmed && !pending) onConfirm();
          }}
        >
          <Field label={prompt}>
            {(field) => (
              <input
                {...field}
                className="input"
                value={typed}
                autoFocus
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                onChange={(event) => setTyped(event.target.value)}
              />
            )}
          </Field>
          {failure && <Problem failure={failure} />}
          <div className="actions">
            <button type="submit" className="button danger" disabled={!confirmed || pending}>
              {pending ? t('share.deleting') : action}
            </button>
            <button type="button" className="text-button" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="button danger" onClick={() => setOpen(true)}>
          {action}
        </button>
      )}
    </section>
  );
}
