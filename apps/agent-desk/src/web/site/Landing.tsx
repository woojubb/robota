import { Action } from '@robota-sdk/product-design';
import { useEffect, useState } from 'react';

import { LIMITS, type IPublicAgent, type ISessionView, type TLocale } from '../../shared/contract';
import { call, turnPort, visitorPath } from '../api';
import { useDayClock, useWords } from '../words';
import { Conversation } from '../chat/Conversation';
import { MessageCard } from '../chat/MessageCard';
import { Reply } from '../chat/Reply';
import { Steps } from '../chat/Steps';
import { useConversation } from '../chat/turn';
import { Icon } from '../ui/Icon';
import { Monogram } from '../ui/kit';
import { Link } from './Link';
import { EntryFields } from './EntryFields';
import { CONTACT, PLAN_ID } from './Frame';
import { guideFor } from './guide';

const CREATE = '/app/new';

/** Whether new accounts are closed for now; the page is written for the usual case, that they are not. */
function useClosed(): boolean {
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    call<ISessionView>('GET', '/session', { signal: controller.signal }).then(
      ({ signUp }) => setClosed(signUp === false),
      // Whoever signs in is told there.
      () => undefined,
    );
    return () => controller.abort();
  }, []);
  return closed;
}

export function Landing() {
  const { t } = useWords();
  const closed = useClosed();
  return (
    <main id="content" tabIndex={-1} className="landing">
      <section className="hero page">
        <div className="hero-words">
          <h1>{t('landing.title')}</h1>
          <p className="lede">{t('landing.lede')}</p>
          <Action variant="primary" size="lg" href={CREATE} label={t('landing.make')} />
          <p className="aside">
            {closed ? t('landing.closed') : <a href={`#${PLAN_ID}`}>{t('landing.makeNote')}</a>}
          </p>
        </div>
        <FrontDesk />
      </section>
      <HowItWorks />
      <Log />
      <Limits />
      <Plan closed={closed} />
      <Questions />
      <section className="end">
        <div className="page">
          <h2>{t('landing.end.title')}</h2>
          <p className="lede">{t('landing.end.text')}</p>
          <Link className="button large" href={CREATE}>
            {t('landing.make')}
          </Link>
          {closed && <p className="aside">{t('landing.closed')}</p>}
        </div>
      </section>
    </main>
  );
}

/**
 * A real agent where one is published for this site, and an example to read where there is none, where it
 * does not answer, or where no script runs. The page arrives with the example in it; its styles show a
 * desk that waits for the agent instead while one is on its way.
 */
function FrontDesk() {
  const { locale } = useWords();
  const [found, setFound] = useState<{ locale: TLocale; agent?: IPublicAgent }>();
  useEffect(() => {
    const slug = guideFor(locale);
    if (!slug) return;
    const controller = new AbortController();
    const { signal } = controller;
    call<IPublicAgent>('GET', `/public/${encodeURIComponent(slug)}`, { signal }).then(
      (agent) => setFound({ locale, agent }),
      () => {
        if (!signal.aborted) setFound({ locale });
      },
    );
    return () => controller.abort();
  }, [locale]);
  const answer = found?.locale === locale ? found : undefined;
  if (answer?.agent) return <LiveDesk key={answer.agent.slug} agent={answer.agent} />;
  return <StillDesk expecting={!answer} />;
}

function DeskHead({ name }: { name: string }) {
  const { t } = useWords();
  return (
    <div className="front-head">
      <Monogram name={name} />
      <div>
        <p className="front-name">{name}</p>
        <p>{t('chat.aiAgent')}</p>
      </div>
    </div>
  );
}

function LiveDesk({ agent }: { agent: IPublicAgent }) {
  const { conversation, state } = useConversation(() => turnPort(visitorPath(agent.slug)));
  return (
    <div className="front">
      <div className="front-desk">
        <DeskHead name={agent.name} />
        <Conversation conversation={conversation} state={state} agent={agent} />
      </div>
      <LiveNote />
    </div>
  );
}

/** Under a real agent: what it is, who reads along and what never to write. */
function LiveNote() {
  const { t } = useWords();
  return (
    <div className="front-note aside">
      <p>{t('landing.live')}</p>
      <p>{t('landing.notice')}</p>
    </div>
  );
}

/** `expecting`: nobody knows yet whether a real agent takes this place. */
function StillDesk({ expecting }: { expecting: boolean }) {
  const { t } = useWords();
  return (
    <figure className={expecting ? 'front expecting' : 'front'}>
      <div className="front-wait">
        <div className="front-head">
          <span className="monogram" />
          <div>
            <p className="front-name">
              <span className="front-blank" />
            </p>
            <p>{t('chat.aiAgent')}</p>
          </div>
        </div>
        <p className="steps">
          <span className="dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>{' '}
          {t('landing.waiting')}
        </p>
        <div className="composer-dock">
          <div className="composer" />
        </div>
      </div>
      <LiveNote />
      <div className="front-desk still">
        <DeskHead name={t('landing.example.name')} />
        <div className="thread-inner">
          <p className="said">{t('landing.example.question')}</p>
          <Steps
            turn={{
              status: 'done',
              steps: [
                {
                  kind: 'search',
                  query: t('landing.example.query'),
                  titles: [t('landing.example.source')],
                },
              ],
            }}
          />
          <Reply text={t('landing.example.answer')} />
          <p className="said">{t('landing.example.question2')}</p>
          <Reply text={t('landing.example.answer2')} />
        </div>
      </div>
      <figcaption className="aside">{t('landing.still')}</figcaption>
    </figure>
  );
}

function HowItWorks() {
  const { t } = useWords();
  return (
    <section className="steps-section page">
      <h2 className="section-title">{t('landing.steps.title')}</h2>
      <ol>
        <li>
          <div>
            <h3>{t('landing.steps.tell.title')}</h3>
            <p>{t('landing.steps.tell.text')}</p>
          </div>
          {/* Pieces of the real pages, shown and not used: `inert` keeps them out of the way. */}
          <div className="piece" inert>
            <EntryFields
              title={t('landing.steps.tell.entryTitle')}
              text={t('landing.steps.tell.entryText')}
            />
            <div className="actions">
              <span className="button">{t('knowledge.add')}</span>
            </div>
          </div>
        </li>
        <li>
          <div>
            <h3>{t('landing.steps.answer.title')}</h3>
            <p>{t('landing.steps.answer.text')}</p>
          </div>
          <div className="piece talk" inert>
            <p className="said">{t('landing.steps.answer.question')}</p>
            <Steps
              turn={{
                status: 'done',
                steps: [
                  {
                    kind: 'search',
                    query: t('landing.steps.answer.query'),
                    titles: [t('landing.steps.answer.source')],
                  },
                ],
              }}
            />
            <Reply text={t('landing.steps.answer.reply')} />
          </div>
        </li>
        <li>
          <div>
            <h3>{t('landing.steps.message.title')}</h3>
            <p>{t('landing.steps.message.text')}</p>
          </div>
          <div className="piece" inert>
            <p className="said">{t('landing.steps.message.question')}</p>
            <MessageCard
              key={t('landing.steps.message.note')}
              agentName={t('landing.steps.message.agent')}
              draft={{
                name: t('landing.steps.message.name'),
                contact: t('landing.steps.message.contact'),
                note: t('landing.steps.message.note'),
              }}
            />
          </div>
        </li>
      </ol>
    </section>
  );
}

const LOG = ['class', 'shop', 'house'] as const;

/** Three moments, written the way a desk keeps its log: when, where, what was asked, what was said. */
function Log() {
  const { t } = useWords();
  return (
    <section className="log">
      <div className="page">
        <h2 className="section-title">{t('landing.log.title')}</h2>
        <ol>
          {LOG.map((name) => (
            <li key={name}>
              <p className="log-time">{t(`landing.log.${name}.time`)}</p>
              <div className="log-who">
                <h3>{t(`landing.log.${name}.who`)}</h3>
                <p>{t(`landing.log.${name}.owner`)}</p>
              </div>
              <dl>
                <div>
                  <dt>{t('landing.log.asked')}</dt>
                  <dd>{t(`landing.log.${name}.question`)}</dd>
                </div>
                <div>
                  <dt>{t('landing.log.answered')}</dt>
                  <dd>{t(`landing.log.${name}.answer`)}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

const LIMIT_NOTES = ['source', 'unknown', 'actions', 'person'] as const;

function Limits() {
  const { t } = useWords();
  return (
    <section className="split page">
      <div>
        <h2 className="section-title">{t('landing.limits.title')}</h2>
        <p>{t('landing.limits.lede')}</p>
      </div>
      <ul className="ruled">
        {LIMIT_NOTES.map((name) => (
          <li key={name}>
            <h3>{t(`landing.limits.${name}.title`)}</h3>
            <p>{t(`landing.limits.${name}.text`)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What a day holds, and what an account and an agent hold, as the server counts it. */
const PLAN = [
  [
    'day',
    [
      // What is read and written counts as well, so a day can end before that many.
      ['answers', LIMITS.agentMessagesPerDay, 'upTo'],
      ['allAnswers', LIMITS.ownerMessagesPerDay, 'upTo'],
      ['visitor', LIMITS.visitorMessagesPerDay, 'upTo', 'visitorNote'],
    ],
  ],
  [
    'size',
    [
      ['agents', LIMITS.agentsPerOwner, 'things'],
      ['entries', LIMITS.knowledgeEntries, 'things'],
      ['chars', LIMITS.knowledgeTotalChars, 'letters'],
      ['kept', LIMITS.conversationDays, 'days'],
    ],
  ],
] as const;
const INCLUDED = ['share', 'embed', 'inbox', 'sources', 'tries'] as const;
const PLAN_QUESTIONS = ['spent', 'more', 'later'] as const;

function Plan({ closed }: { closed: boolean }) {
  const { t, number } = useWords();
  const time = useDayClock(t('landing.plan.dayStart'));
  return (
    <section className="plan-section page" id={PLAN_ID}>
      <h2 className="section-title">{t('landing.plan.title')}</h2>
      <p className="lede">{t('landing.plan.lede')}</p>
      <div className="plan">
        <div className="plan-offer">
          <p className="plan-price">{t('landing.plan.price')}</p>
          <p className="aside">{t('landing.plan.card')}</p>
          <Link className="button large" href={CREATE}>
            {t('landing.make')}
          </Link>
          {closed && <p className="aside">{t('landing.closed')}</p>}
          <h3>{t('landing.plan.with')}</h3>
          <ul className="plan-included">
            {INCLUDED.map((name) => (
              <li key={name}>
                <Icon name="check" />
                {t(`landing.plan.included.${name}`)}
              </li>
            ))}
          </ul>
        </div>
        <div className="plan-amounts">
          {PLAN.map(([group, rows]) => (
            <div key={group}>
              <h3>{t(`landing.plan.${group}`)}</h3>
              <dl className="tariff">
                {rows.map(([name, value, as, note]) => (
                  <div key={name}>
                    <dt>
                      {t(`landing.plan.${name}`)}
                      {note && <small>{t(`landing.plan.${note}`)}</small>}
                    </dt>
                    <dd>{t(`landing.plan.${as}`, { count: number(value) })}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      </div>
      <ul className="plan-questions">
        {PLAN_QUESTIONS.map((name) => (
          <li key={name}>
            <h3>{t(`landing.plan.${name}.title`)}</h3>
            <p>
              {t(`landing.plan.${name}.text`, { time })}
              {name === 'more' && (
                <>
                  {' '}
                  <a href={`mailto:${CONTACT}`}>{CONTACT}</a>
                </>
              )}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

const FAQ = ['first', 'public', 'site', 'language', 'kept', 'stop'] as const;

function Questions() {
  const { t } = useWords();
  return (
    <section className="split page">
      <h2 className="section-title">{t('landing.faq.title')}</h2>
      <div className="faq">
        {FAQ.map((name) => (
          <details key={name} name="faq">
            <summary>
              <h3>{t(`landing.faq.${name}.q`)}</h3>
              <Icon name="down" />
            </summary>
            <p>{t(`landing.faq.${name}.a`, { days: LIMITS.conversationDays })}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
