import { useEffect, useRef, useState } from 'react';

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
import { Ask, Field, lengthOf, Problem } from '../../ui/kit';
import { useSite } from '../context';
import { setLeaveGuard } from '../router';
import type { ITabProps } from './tab-props';
import { useDraft } from './drafts';
import { useRequest } from './hooks';
import { TimeZone } from './TimeZone';

/** Only what the owner touched. The rest shows what is saved, also when another tab saved it. */
type TChanges = Partial<IAgentSettings>;

const same = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other);
const without = (changes: TChanges, drop: (field: keyof IAgentSettings) => boolean) => {
  const kept = Object.entries(changes).filter(([field]) => !drop(field as keyof IAgentSettings));
  return kept.length > 0 ? (Object.fromEntries(kept) as TChanges) : undefined;
};
/** As it is sent: an empty question is a place to type in, not a question. */
const clean = (changes: TChanges) =>
  Object.fromEntries(
    Object.entries(changes).map(([field, value]) => [
      field,
      Array.isArray(value)
        ? value.map((line) => line.trim()).filter(Boolean)
        : typeof value === 'string'
          ? value.trim()
          : value,
    ]),
  ) as TChanges;

export function ProfileTab({ agent, onChange }: ITabProps) {
  const { t } = useWords();
  const { languageNames } = useSite();
  const [changes = {}, setChanges] = useDraft<TChanges>(`${agent.id}/profile`);
  /** What stands in the fields as it was typed, also where it comes to the same as what is saved. */
  const [typed, setTyped] = useState<TChanges>({});
  const draft: IAgentSettings = { ...agent, ...changes, ...typed };
  const [justSaved, setJustSaved] = useState(false);
  const [leave, setLeave] = useState<() => void>();
  const { pending, failure, run } = useRequest();
  const list = useRef<HTMLDivElement>(null);

  const unsaved = without(clean(changes), (field) => same(clean(changes)[field], agent[field]));
  const dirty = unsaved !== undefined;
  const purposeOver = lengthOf(draft.purpose) - LIMITS.purposeChars;
  const greetingOver = lengthOf(draft.greeting) - LIMITS.greetingChars;
  const complete =
    draft.name.trim() !== '' &&
    draft.purpose.trim() !== '' &&
    draft.greeting.trim() !== '' &&
    purposeOver <= 0 &&
    greetingOver <= 0;

  const change = (part: TChanges) => {
    setTyped((now) => ({ ...now, ...part }));
    setChanges((now) => {
      const next = { ...now, ...part };
      // While a save is under way, what is saved is about to change, and going back to it is a change too.
      return without(next, (field) => !pending && same(clean(next)[field], agent[field]));
    });
    setJustSaved(false);
  };

  useEffect(() => {
    if (!dirty) return;
    setLeaveGuard((go) => setLeave(() => go));
    return () => setLeaveGuard(undefined);
  }, [dirty]);

  const save = async () => {
    const view = await run(() =>
      call<IAgentView>('PATCH', `/agents/${encodeURIComponent(agent.id)}`, { body: unsaved }),
    );
    if (!view) return;
    onChange(view);
    // What was typed meanwhile is not saved yet.
    setChanges((now) => without(now ?? {}, (field) => same(now?.[field], changes[field])));
    setTyped({});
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
        <TimeZone value={draft.timeZone} onChange={(timeZone) => change({ timeZone })} />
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
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  setChanges(undefined);
                  setTyped({});
                }}
              >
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
        <Ask
          title={t('profile.leaveTitle')}
          text={t('profile.leaveText')}
          stay={t('profile.stay')}
          go={t('profile.leave')}
          onStay={() => setLeave(undefined)}
          onGo={() => {
            setLeave(undefined);
            leave();
          }}
        />
      )}
    </section>
  );
}
