import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import type { TFailure } from '../api';
import { nextDay, useChatWords } from '../words';
import { Problem } from '../ui/kit';
import { Composer } from './Composer';
import { LapsedCard, MessageCard } from './MessageCard';
import { Reply } from './Reply';
import { useStartOver } from './StartOver';
import { Steps } from './Steps';
import {
  canRetry,
  isOpen,
  wasSent,
  type IConversation,
  type IConversationState,
  type IExchange,
} from './turn';

/** A new conversation is the way on from these. */
const NEEDS_NEW: ReadonlySet<TFailure> = new Set(['conversation_full', 'not_found']);
/** The limits of the owner's own agents, as their desk counts them. */
const OWN_LIMITS: ReadonlySet<TFailure> = new Set(['agent_daily_limit', 'owner_daily_limit']);
/** Trying again does not help before the next day starts, or before the service is back. */
const NEEDS_TIME: ReadonlySet<TFailure> = new Set([
  ...OWN_LIMITS,
  'visitor_daily_limit',
  'service_daily_limit',
  'paused',
]);
const isDaily = (failure: TFailure | undefined) => failure?.endsWith('_daily_limit') ?? false;
const MINUTE_MS = 60_000;
/** An answer usually takes less; whoever waits longer is told that nothing is broken. */
const SLOW_AFTER_MS = 20_000;

interface IConversationProps {
  conversation: IConversation;
  state: IConversationState;
  agent: { name: string; greeting: string; starters: readonly string[] };
  /** Above the greeting: what the page wants to say before anything is asked. */
  intro?: ReactNode;
  /** Beside a refusal because of the owner's limits for a day: where this page leads to from there. */
  limitNote?: ReactNode;
}

/** The thread and the box to write in. The space around it belongs to the page that shows it. */
export function Conversation(props: IConversationProps) {
  const { conversation, state, agent, intro, limitNote } = props;
  const { t } = useChatWords();
  const scroller = useRef<HTMLDivElement>(null);
  const latest = useRef<HTMLLIElement>(null);
  const { exchanges, current, phase } = state;
  const startOver = useStartOver(conversation);

  // Many controls here disappear once they are used. The focus then stays in the conversation instead of
  // falling back to the top of the page; the thread takes it, so no phone keyboard opens.
  const act = (action: () => void) => {
    action();
    scroller.current?.focus({ preventScroll: true });
  };
  const started = useRef(exchanges.length > 0);
  useLayoutEffect(() => {
    if (started.current && exchanges.length === 0 && document.activeElement === document.body)
      scroller.current?.focus({ preventScroll: true });
    started.current = exchanges.length > 0;
  }, [exchanges]);

  // The newest exchange stays in view from its start: a long answer is read from its first line. One that
  // went out by itself follows an answer nobody has read yet, so it stays below that one until it asks
  // the visitor for something.
  const before = useRef({ count: exchanges.length, key: current?.key });
  const byItself = useRef<number>(undefined);
  useLayoutEffect(() => {
    const { count, key } = before.current;
    before.current = { count: exchanges.length, key: current?.key };
    if (count === exchanges.length && key !== current?.key) byItself.current = current?.key;
    const box = scroller.current;
    const item = latest.current;
    if (!box || !item) return;
    if (current?.key === byItself.current && current?.turn?.status !== 'confirm') return;
    const top = item.getBoundingClientRect().top - box.getBoundingClientRect().top;
    box.scrollTop = Math.min(box.scrollTop + top - 16, box.scrollHeight);
    // Not while the visitor types in a drafted message: that changes the exchange, not what is shown.
  }, [exchanges.length, current?.key, current?.turn, current?.failure]);

  return (
    <section className="conversation">
      {/* In the order of the keys, so it can be scrolled without a mouse when nothing in it takes one. */}
      <div
        className="thread"
        ref={scroller}
        tabIndex={0}
        role="group"
        aria-label={t('chat.conversation', { name: agent.name })}
      >
        <div className="thread-inner">
          {intro}
          <Reply text={agent.greeting} />
          {exchanges.length === 0 && agent.starters.length > 0 && (
            <ul className="starters" aria-label={t('chat.starters')}>
              {agent.starters.map((starter) => (
                <li key={starter}>
                  <button type="button" onClick={() => act(() => conversation.send(starter))}>
                    {starter}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <ol className="exchanges">
            {exchanges.map((exchange) => (
              <li key={exchange.key} ref={exchange === current ? latest : undefined}>
                <Exchange
                  exchange={exchange}
                  agentName={agent.name}
                  conversation={conversation}
                  act={act}
                  onStartOver={startOver.ask}
                  limitNote={limitNote}
                  state={exchange === current ? state : undefined}
                />
              </li>
            ))}
          </ol>
        </div>
      </div>
      <Announcer exchanges={exchanges} />
      <div className="composer-dock">
        <Composer onSend={(text) => conversation.send(text)} busy={phase !== 'idle'} />
      </div>
      {startOver.question}
    </section>
  );
}

interface IExchangeProps {
  exchange: IExchange;
  agentName: string;
  conversation: IConversation;
  /** Does something whose control may disappear. */
  act: (action: () => void) => void;
  onStartOver: () => void;
  limitNote?: ReactNode;
  /** Only for the one exchange that can still change. */
  state?: IConversationState;
}

function Exchange(props: IExchangeProps) {
  const { exchange, agentName, conversation, act, onStartOver, limitNote, state } = props;
  const { t } = useChatWords();
  const { turn, failure, failedAt, text, written, ending, waiting } = exchange;
  useMinutes(isDaily(failure));
  const dayOver = isDaily(failure) && Date.now() >= nextDay(failedAt ?? 0);
  // The message went out and only the answer after it is missing: no failure to the visitor.
  const delivered = failure !== undefined && !isOpen(turn) && wasSent(turn);
  const confirming = state?.phase === 'confirm' && turn?.draft;
  return (
    <>
      <p className="said">
        <span className="hidden">{t('chat.you')}: </span>
        {text}
      </p>
      {waiting && <p className="after">{t('chat.waiting')}</p>}
      {!waiting && (!failure || wasSent(turn)) && <Steps turn={turn} />}
      {confirming && (
        <MessageCard
          key={turn.id}
          agentName={agentName}
          draft={written ?? confirming}
          sending={state.deciding}
          failure={state.decisionFailure}
          onEdit={(draft) => conversation.edit(draft)}
          onDecide={(decision) => act(() => conversation.decide(decision))}
        />
      )}
      {state?.phase === 'working' && <Slow onStartOver={onStartOver} />}
      {turn?.status === 'done' && turn.reply && <Reply text={turn.reply} />}
      {turn?.status === 'done' && turn.cut && <p className="after">{t('chat.cut')}</p>}
      {delivered && <p className="after">{t('chat.sentNoAnswer')}</p>}
      {ending &&
        (ending === 'lapsed' && state && written ? (
          <LapsedCard
            written={written}
            onAskAgain={(again) => act(() => conversation.send(again))}
          />
        ) : (
          <Steps turn={{ status: 'done', steps: [{ kind: 'message', sent: false }] }} />
        ))}
      {failure && !delivered && !ending && (
        <div className="failed">
          {failure === 'not_found' ? (
            <Problem>{t('chat.gone')}</Problem>
          ) : (
            <Problem failure={failure} at={failedAt} />
          )}
          {OWN_LIMITS.has(failure) && limitNote}
          {state && NEEDS_NEW.has(failure) && (
            <button type="button" className="text-button" onClick={onStartOver}>
              {t('common.startOver')}
            </button>
          )}
          {state &&
            canRetry(exchange) &&
            !NEEDS_NEW.has(failure) &&
            (dayOver || !NEEDS_TIME.has(failure)) && (
              <button
                type="button"
                className="text-button"
                onClick={() => act(() => conversation.retry())}
              >
                {t(isOpen(turn) ? 'common.tryAgain' : 'chat.sendAgain')}
              </button>
            )}
        </div>
      )}
    </>
  );
}

/** Draws again as time goes by, while what is said depends on it. */
function useMinutes(running: boolean) {
  const [, draw] = useState(0);
  useEffect(() => {
    if (!running) return;
    const again = () => draw((count) => count + 1);
    const timer = setInterval(again, MINUTE_MS);
    document.addEventListener('visibilitychange', again);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', again);
    };
  }, [running]);
}

/** Says after a while that an answer takes longer than usual. It starts anew with every wait. */
function Slow({ onStartOver }: { onStartOver: () => void }) {
  const { t } = useChatWords();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!slow) return null;
  return (
    <div className="slow" role="status">
      <p className="after">{t('chat.slow')}</p>
      <button type="button" className="text-button" onClick={onStartOver}>
        {t('common.startOver')}
      </button>
    </div>
  );
}

/** Says each answer once to a screen reader, without reading the steps or repeating on a reload. */
function Announcer({ exchanges }: { exchanges: readonly IExchange[] }) {
  const { t } = useChatWords();
  const region = useRef<HTMLDivElement>(null);
  // The newest one there is something to say about: an answer and the next message can come at once.
  const exchange = exchanges.findLast(({ turn, failure }) => turn || failure);
  const said = useRef(exchange?.turn?.status === 'done' ? exchange.key : -1);
  const newest = useRef(-1);
  const { key, turn, failure, ending } = exchange ?? {};
  const waiting = exchanges.some((entry) => entry.waiting);
  useEffect(() => {
    if (region.current && waiting) region.current.textContent = t('chat.waiting');
  }, [waiting, t]);
  useEffect(() => {
    // While a message is tried again there is nothing to say about it, and the one before it is old.
    if (!region.current || key === undefined || key < newest.current) return;
    newest.current = key;
    if (ending === 'lapsed')
      region.current.textContent = `${t('chat.lapsedTitle')}. ${t('chat.lapsedText')}`;
    else if (ending) region.current.textContent = t('chat.messageNotSent');
    else if (failure && !isOpen(turn) && wasSent(turn))
      region.current.textContent = `${t('chat.messageSent')}. ${t('chat.sentNoAnswer')}`;
    else if (turn?.status === 'confirm') region.current.textContent = t('chat.cardTitle');
    else if (failure) region.current.textContent = '';
    else if (turn?.status === 'done' && said.current !== key) {
      said.current = key;
      region.current.textContent = turn.reply ?? '';
    }
  }, [key, turn, failure, ending, t]);
  return <div className="hidden" aria-live="polite" ref={region} />;
}
