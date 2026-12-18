import { useEffect, useMemo, useRef, useState } from 'react';

import {
  ACCENTS,
  LIMITS,
  LOCALES,
  type IAgentSettings,
  type IAgentView,
  type TLocale,
} from '../../../shared/contract';
import { call } from '../../api';
import { useWords } from '../../words';
import { Icon } from '../../ui/Icon';
import { Field, lengthOf, Problem, Window } from '../../ui/kit';
import { useSite } from '../context';
import { setLeaveGuard } from '../router';
import type { ITabProps } from './AgentPage';
import { useRequest } from './hooks';

const settingsOf = (agent: IAgentView): IAgentSettings => ({
  name: agent.name,
  purpose: agent.purpose,
  greeting: agent.greeting,
  starters: agent.starters,
  locale: agent.locale,
  accent: agent.accent,
  takesMessages: agent.takesMessages,
});

export function ProfileTab({ agent, onChange }: ITabProps) {
  const { t } = useWords();
  const { languageNames } = useSite();
  const saved = useMemo(() => settingsOf(agent), [agent]);
  const [draft, setDraft] = useState(saved);
  const [justSaved, setJustSaved] = useState(false);
  const [leave, setLeave] = useState<() => void>();
  const { pending, failure, run } = useRequest();
  const list = useRef<HTMLDivElement>(null);

  // An empty question is a place to type in, not a question.
  const clean: IAgentSettings = {
    ...draft,
    starters: draft.starters.map((starter) => starter.trim()).filter(Boolean),
  };
  const dirty = JSON.stringify(clean) !== JSON.stringify(saved);
  const purposeOver = lengthOf(draft.purpose) - LIMITS.purposeChars;
  const greetingOver = lengthOf(draft.greeting) - LIMITS.greetingChars;
  const complete =
    draft.name.trim() !== '' &&
    draft.purpose.trim() !== '' &&
    draft.greeting.trim() !== '' &&
    purposeOver <= 0 &&
    greetingOver <= 0;

  const change = (part: Partial<IAgentSettings>) => {
    setDraft((now) => ({ ...now, ...part }));
    setJustSaved(false);
  };

  useEffect(() => {
    if (!dirty) return;
    setLeaveGuard((go) => setLeave(() => go));
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener('beforeunload', warn);
    return () => {
      setLeaveGuard(undefined);
      removeEventListener('beforeunload', warn);
    };
  }, [dirty]);

  const save = async () => {
    const view = await run(() =>
      call<IAgentView>('PATCH', `/agents/${encodeURIComponent(agent.id)}`, { body: clean }),
    );
    if (!view) return;
    onChange(view);
    setDraft(settingsOf(view));
    setJustSaved(true);
  };

  return (
    <section className="tab">
      <div className="tab-intro">
        <h2>{t('profile.title')}</h2>
      </div>
      <form
        className="form profile"
        onSubmit={(event) => {
          event.preventDefault();
          if (dirty && complete) void save();
        }}
      >
        <Field label={t('profile.name')}>
          {(props) => (
            <input
              {...props}
              className="input"
              value={draft.name}
              maxLength={LIMITS.nameChars}
              autoComplete="off"
              onChange={(event) => change({ name: event.target.value })}
            />
          )}
        </Field>
        <Field
          label={t('profile.purpose')}
          note={
            purposeOver > 0 && (
              <span className="count over">{t('chat.over', { count: purposeOver })}</span>
            )
          }
        >
          {(props) => (
            <textarea
              {...props}
              className="input"
              rows={5}
              value={draft.purpose}
              onChange={(event) => change({ purpose: event.target.value })}
            />
          )}
        </Field>
        <Field
          label={t('profile.greeting')}
          hint={t('profile.greetingHint')}
          note={
            greetingOver > 0 && (
              <span className="count over">{t('chat.over', { count: greetingOver })}</span>
            )
          }
        >
          {(props) => (
            <textarea
              {...props}
              className="input"
              rows={3}
              value={draft.greeting}
              onChange={(event) => change({ greeting: event.target.value })}
            />
          )}
        </Field>
        <div className="field" ref={list} role="group" aria-labelledby="starters-label">
          <span className="label" id="starters-label">
            {t('profile.starters')}
          </span>
          <span className="hint">{t('profile.startersHint', { limit: LIMITS.starters })}</span>
          {draft.starters.map((starter, index) => (
            <div key={index} className="starter-row">
              <input
                className="input"
                value={starter}
                maxLength={LIMITS.starterChars}
                aria-label={t('profile.starter', { number: index + 1 })}
                onChange={(event) =>
                  change({
                    starters: draft.starters.map((other, at) =>
                      at === index ? event.target.value : other,
                    ),
                  })
                }
              />
              <button
                type="button"
                className="icon-button"
                aria-label={t('profile.removeStarter', { number: index + 1 })}
                onClick={() => change({ starters: draft.starters.filter((_, at) => at !== index) })}
              >
                <Icon name="close" />
              </button>
            </div>
          ))}
          {draft.starters.length < LIMITS.starters && (
            <button
              type="button"
              className="text-button add-starter"
              onClick={() => {
                change({ starters: [...draft.starters, ''] });
                requestAnimationFrame(() =>
                  list.current
                    ?.querySelector<HTMLInputElement>('.starter-row:last-of-type input')
                    ?.focus(),
                );
              }}
            >
              <Icon name="plus" />
              {t('profile.addStarter')}
            </button>
          )}
        </div>
        <fieldset className="field">
          <legend className="label">{t('profile.accent')}</legend>
          <div className="choices">
            {ACCENTS.map((accent) => (
              <label key={accent} className="choice" data-accent={accent}>
                <input
                  type="radio"
                  name="accent"
                  checked={draft.accent === accent}
                  onChange={() => change({ accent })}
                />
                <span className="swatch" aria-hidden="true" />
                {t(`profile.accents.${accent}`)}
              </label>
            ))}
          </div>
        </fieldset>
        <Field label={t('profile.language')} hint={t('profile.languageHint')}>
          {(props) => (
            <div className="select">
              <select
                {...props}
                className="input"
                value={draft.locale}
                onChange={(event) => change({ locale: event.target.value as TLocale })}
              >
                {LOCALES.map((locale) => (
                  <option key={locale} value={locale} lang={locale}>
                    {languageNames[locale]}
                  </option>
                ))}
              </select>
              <Icon name="down" />
            </div>
          )}
        </Field>
        <label className="switch-row">
          <span>
            <span className="label">{t('profile.takesMessages')}</span>
            <span className="hint">{t('profile.takesMessagesHint')}</span>
          </span>
          <span className="switch">
            <input
              type="checkbox"
              role="switch"
              checked={draft.takesMessages}
              onChange={(event) => change({ takesMessages: event.target.checked })}
            />
            <span />
          </span>
        </label>
        {failure && <Problem failure={failure} />}
        <div className={dirty ? 'save-bar dirty' : 'save-bar'}>
          <p role="status">{dirty ? t('profile.unsaved') : justSaved ? t('profile.saved') : ''}</p>
          {dirty && (
            <div className="actions">
              <button type="button" className="text-button" onClick={() => setDraft(saved)}>
                {t('profile.discard')}
              </button>
              <button type="submit" className="button" disabled={!complete || pending}>
                {t(pending ? 'agent.saving' : 'profile.save')}
              </button>
            </div>
          )}
        </div>
      </form>
      {leave && (
        <Window title={t('profile.leaveTitle')} onClose={() => setLeave(undefined)}>
          <div className="form">
            <p>{t('profile.leaveText')}</p>
            <div className="actions">
              <button type="button" className="button" onClick={() => setLeave(undefined)}>
                {t('profile.stay')}
              </button>
              <button
                type="button"
                className="button danger"
                onClick={() => {
                  setLeave(undefined);
                  leave();
                }}
              >
                {t('profile.leave')}
              </button>
            </div>
          </div>
        </Window>
      )}
    </section>
  );
}
