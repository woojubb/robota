import { useEffect, useMemo, useState } from 'react';

import { LOCALES, type IPublicAgent, type TLocale } from '../../shared/contract';
import { call, failureOf, turnPort, visitorPath, type TFailure } from '../api';
import { pickLocale, readStored, writeStored } from '../locale';
import { createWords, useChatWords, WordsContext, type IWords } from '../words';
import { Conversation } from '../chat/Conversation';
import { useConversation } from '../chat/turn';
import { Icon } from '../ui/Icon';
import { Monogram, Problem } from '../ui/kit';
import { ReportWindow } from './ReportWindow';
import { tellHost, useFrameFocus, useVisibleFrame } from './frame';

/** A visitor's language choice is theirs alone, apart from the one an owner made for the site. */
const LANGUAGE_KEY = 'desk-visitor-language';
/** What a message file holds; the visitor's page loads only the sections it shows. */
export type TMessageFiles = Record<TLocale, { common: { thisLanguage: string } }>;

interface IVisitorPageProps {
  slug: string;
  embedded: boolean;
  messages: TMessageFiles;
}

type TLoad = { agent: IPublicAgent } | { failure: TFailure } | undefined;

export function VisitorPage({ slug, embedded, messages }: IVisitorPageProps) {
  const [load, setLoad] = useState<TLoad>();
  const [attempt, setAttempt] = useState(0);
  const [choice, setChoice] = useState(() => readStored('local', LANGUAGE_KEY));
  const agent = load && 'agent' in load ? load.agent : undefined;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    call<IPublicAgent>('GET', `/public/${encodeURIComponent(slug)}`, { signal }).then(
      (found) => setLoad({ agent: found }),
      (error: unknown) => {
        if (!signal.aborted) setLoad({ failure: failureOf(error) });
      },
    );
    return () => controller.abort();
  }, [slug, attempt]);

  const locale = pickLocale({
    search: choice ? '' : location.search,
    saved: choice,
    content: agent?.locale,
    browser: navigator.languages,
  });
  const words = useMemo(() => createWords(locale, messages[locale]) as IWords, [locale, messages]);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dataset.accent = agent?.accent ?? '';
    document.documentElement.dataset.embed = embedded ? '1' : '';
    if (agent) document.title = agent.name;
  }, [locale, agent, embedded]);
  useVisibleFrame();
  useEffect(() => {
    if (!embedded) return;
    tellHost('ready');
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) tellHost('close');
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [embedded]);

  const chooseLanguage = (next: TLocale) => {
    writeStored('local', LANGUAGE_KEY, next);
    setChoice(next);
  };

  return (
    <WordsContext value={words}>
      {agent ? (
        <Desk
          agent={agent}
          embedded={embedded}
          languages={<Languages current={locale} messages={messages} onChoose={chooseLanguage} />}
        />
      ) : (
        <main className="closed">
          {load && 'failure' in load ? (
            <Closed
              failure={load.failure}
              onRetry={() => {
                setLoad(undefined);
                setAttempt(attempt + 1);
              }}
            />
          ) : (
            <Opening />
          )}
        </main>
      )}
    </WordsContext>
  );
}

function Opening() {
  const { t } = useChatWords();
  return (
    <p className="opening" role="status">
      {t('common.loading')}
    </p>
  );
}

function Closed({ failure, onRetry }: { failure: TFailure; onRetry: () => void }) {
  const { t } = useChatWords();
  if (failure === 'not_found')
    return (
      <>
        <h1>{t('visitor.missingTitle')}</h1>
        <p>{t('visitor.missingText')}</p>
        <p>
          <a href="/">{t('visitor.missingLink')}</a>
        </p>
      </>
    );
  return (
    <>
      <h1>{t('visitor.failedTitle')}</h1>
      <Problem failure={failure} />
      <p>
        <button type="button" className="button quiet" onClick={onRetry}>
          {t('common.tryAgain')}
        </button>
      </p>
    </>
  );
}

interface ILanguagesProps {
  current: TLocale;
  messages: TMessageFiles;
  onChoose: (locale: TLocale) => void;
}

/** Each language is named by its own message file, so every one reads in itself. */
function Languages({ current, messages, onChoose }: ILanguagesProps) {
  return LOCALES.filter((locale) => locale !== current).map((locale) => (
    <button key={locale} type="button" lang={locale} onClick={() => onChoose(locale)}>
      {messages[locale].common.thisLanguage}
    </button>
  ));
}

interface IDeskProps {
  agent: IPublicAgent;
  embedded: boolean;
  languages: React.ReactNode;
}

function Desk({ agent, embedded, languages }: IDeskProps) {
  const { t, locale } = useChatWords();
  const [reporting, setReporting] = useState(false);
  const { conversation, state } = useConversation(
    () => turnPort(visitorPath(agent.slug)),
    `desk-conversation:${agent.slug}`,
  );
  useFrameFocus(embedded);
  return (
    <div className="desk">
      <header className="desk-head">
        <Monogram name={agent.name} />
        <div className="desk-name">
          <h1>{agent.name}</h1>
          <p>{t('chat.aiAgent')}</p>
        </div>
        {state.exchanges.length > 0 && (
          <button
            type="button"
            className="head-action"
            onClick={() => conversation.startOver()}
            aria-label={embedded ? t('common.startOver') : undefined}
          >
            <Icon name="restart" />
            {!embedded && <span>{t('common.startOver')}</span>}
          </button>
        )}
        {embedded && location.hash === '#full' && (
          <button
            type="button"
            className="icon-button"
            onClick={() => tellHost('close')}
            aria-label={t('common.close')}
          >
            <Icon name="close" />
          </button>
        )}
      </header>
      <main>
        <Conversation conversation={conversation} state={state} agent={agent} />
      </main>
      <footer className="desk-foot">
        <p>{t(embedded ? 'visitor.noticeShort' : 'visitor.notice')}</p>
        <div className="desk-links">
          <button type="button" onClick={() => setReporting(true)}>
            {t('visitor.report')}
          </button>
          <a href={`/terms?lang=${locale}`} target="_blank" rel="noopener">
            {t('common.terms')}
          </a>
          <a href={`/privacy?lang=${locale}`} target="_blank" rel="noopener">
            {t('common.privacy')}
          </a>
          {languages}
        </div>
      </footer>
      {reporting && <ReportWindow slug={agent.slug} onClose={() => setReporting(false)} />}
    </div>
  );
}
