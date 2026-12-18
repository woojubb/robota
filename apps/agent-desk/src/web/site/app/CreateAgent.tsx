import { useState } from 'react';

import { LIMITS, type IAgentView, type ICreateAgentBody } from '../../../shared/contract';
import { call } from '../../api';
import { useWords } from '../../words';
import { Field, lengthOf, Problem } from '../../ui/kit';
import { agentPath, navigate } from '../router';
import { useRequest, useTitle } from './hooks';

const EXAMPLES = ['guests', 'class', 'shop'] as const;

export function CreateAgent({ first = false }: { first?: boolean }) {
  const { t, locale } = useWords();
  const [name, setName] = useState('');
  const [purpose, setPurpose] = useState('');
  const { pending, failure, run } = useRequest();
  const over = lengthOf(purpose) - LIMITS.purposeChars;
  const ready = name.trim() !== '' && purpose.trim() !== '' && over <= 0;
  useTitle(`${t('create.title')} · ${t('common.brand')}`);

  const make = async () => {
    const body: ICreateAgentBody = { name: name.trim(), purpose: purpose.trim(), locale };
    const agent = await run(() => call<IAgentView>('POST', '/agents', { body }));
    if (agent) navigate(agentPath(agent.id), { replace: !first });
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
              onChange={(event) => setName(event.target.value)}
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
                onChange={(event) => setPurpose(event.target.value)}
              />
            )}
          </Field>
          <div className="examples" role="group" aria-label={t('create.examples')}>
            <span aria-hidden="true">{t('create.examples')}</span>
            {EXAMPLES.map((example) => {
              const text = t(`create.${example}.text`);
              return (
                <button
                  key={example}
                  type="button"
                  className="choice"
                  aria-pressed={purpose === text}
                  onClick={() => setPurpose(text)}
                >
                  {t(`create.${example}.label`)}
                </button>
              );
            })}
          </div>
        </div>
        {failure && <Problem failure={failure} />}
        <div className="actions">
          <button type="submit" className="button large" disabled={!ready || pending}>
            {t(pending ? 'create.making' : 'create.submit')}
          </button>
        </div>
      </form>
    </main>
  );
}
