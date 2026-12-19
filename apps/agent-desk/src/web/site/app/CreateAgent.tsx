import { hereZone } from '@robota-sdk/service-kit/web';
import { useState } from 'react';

import { LIMITS, type IAgentView, type ICreateAgentBody } from '../../../shared/contract';
import { call } from '../../api';
import { useWords } from '../../words';
import { Ask, Field, lengthOf, Problem } from '../../ui/kit';
import { agentPath, navigate } from '../router';
import { afterSaving, useDraft } from './drafts';
import { useRequest, useTitle } from './hooks';

const EXAMPLES = ['guests', 'class', 'shop'] as const;

export function CreateAgent({ first = false }: { first?: boolean }) {
  const { t, locale } = useWords();
  const [draft, setDraft] = useDraft<{ name: string; purpose: string }>('new');
  const { name, purpose } = draft ?? { name: '', purpose: '' };
  const write = (part: { name?: string; purpose?: string }) => {
    const next = { name, purpose, ...part };
    setDraft(next.name || next.purpose ? next : undefined);
  };
  /** An example that was chosen while there were other words in its place. */
  const [waiting, setWaiting] = useState<string>();
  const { pending, failure, run } = useRequest();
  const over = lengthOf(purpose) - LIMITS.purposeChars;
  const ready = name.trim() !== '' && purpose.trim() !== '' && over <= 0;
  useTitle(`${t('create.title')} · ${t('common.brand')}`);

  const make = async () => {
    const body: ICreateAgentBody = {
      name: name.trim(),
      purpose: purpose.trim(),
      locale,
      timeZone: hereZone(),
    };
    const agent = await run(() => call<IAgentView>('POST', '/agents', { body }));
    if (!agent) return;
    setDraft(afterSaving(draft));
    navigate(agentPath(agent.id), { replace: !first });
  };

  const examples = EXAMPLES.map((example) => ({
    label: t(`create.${example}.label`),
    text: t(`create.${example}.text`),
  }));
  const choose = (text: string) => {
    const own = purpose.trim() !== '' && examples.every((example) => example.text !== purpose);
    if (own) setWaiting(text);
    else write({ purpose: text });
  };

  return (
    <main id="content" tabIndex={-1} className="page narrow create">
      <h1>{t(first ? 'create.first' : 'create.title')}</h1>
      <p className="lede">{t('create.lede')}</p>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) void make();
        }}
      >
        <Field label={t('create.name')} hint={t('create.nameHint')}>
          {(props) => (
            <input
              {...props}
              className="input"
              value={name}
              maxLength={LIMITS.nameChars}
              placeholder={t('create.namePlaceholder')}
              autoComplete="off"
              onChange={(event) => write({ name: event.target.value })}
            />
          )}
        </Field>
        <div className="purpose">
          <Field
            label={t('create.purpose')}
            hint={t('create.purposeHint')}
            note={over > 0 && <span className="count over">{t('chat.over', { count: over })}</span>}
          >
            {(props) => (
              <textarea
                {...props}
                className="input"
                rows={5}
                value={purpose}
                onChange={(event) => write({ purpose: event.target.value })}
              />
            )}
          </Field>
          <div className="examples" role="group" aria-label={t('create.examples')}>
            <span aria-hidden="true">{t('create.examples')}</span>
            {examples.map(({ label, text }) => (
              <button
                key={label}
                type="button"
                className="choice"
                aria-pressed={purpose === text}
                onClick={() => choose(text)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {failure && <Problem failure={failure} />}
        <div className="actions">
          <button type="submit" className="button large" disabled={!ready || pending}>
            {t(pending ? 'create.making' : 'create.submit')}
          </button>
        </div>
      </form>
      {waiting && (
        <Ask
          title={t('create.replaceTitle')}
          text={t('create.replaceText')}
          stay={t('create.replaceKeep')}
          go={t('create.replaceGo')}
          onStay={() => setWaiting(undefined)}
          onGo={() => {
            write({ purpose: waiting });
            setWaiting(undefined);
          }}
        />
      )}
    </main>
  );
}
