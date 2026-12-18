import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

import type { TFailure } from '../api';
import { useChatWords } from '../words';
import { Problem } from '../ui/kit';
import { Composer } from './Composer';
import { MessageCard } from './MessageCard';
import { Reply } from './Reply';
import { Steps } from './Steps';
import type { IConversation, IConversationState, IExchange } from './turn';

/** A new conversation is the way on from these; from a spent day nothing is, until tomorrow. */
const NEEDS_NEW: ReadonlySet<TFailure> = new Set(['conversation_full', 'not_found']);
const NEEDS_TOMORROW: ReadonlySet<TFailure> = new Set(['agent_daily_limit', 'service_daily_limit']);

interface IConversationProps {
  conversation: IConversation;
  state: IConversationState;
  agent: { name: string; greeting: string; starters: readonly string[] };
  /** Above the greeting: what the page wants to say before anything is asked. */
  intro?: ReactNode;
}

/** The thread and the box to write in. The space around it belongs to the page that shows it. */
export function Conversation({ conversation, state, agent, intro }: IConversationProps) {
  const { t } = useChatWords();
  const scroller = useRef<HTMLDivElement>(null);
  const latest = useRef<HTMLLIElement>(null);
  const { exchanges, phase } = state;
  const last = exchanges.at(-1);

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

  // The newest exchange stays in view from its start: a long answer is read from its first line.
  useLayoutEffect(() => {
    const box = scroller.current;
    const item = latest.current;
    if (!box || !item) return;
    const top = item.getBoundingClientRect().top - box.getBoundingClientRect().top;
    box.scrollTop = Math.min(box.scrollTop + top - 16, box.scrollHeight);
  }, [exchanges]);

  return (
    <section className="conversation" aria-label={t('chat.conversation', { name: agent.name })}>
      <div className="thread" ref={scroller} tabIndex={-1}>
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
              <li key={exchange.key} ref={exchange === last ? latest : undefined}>
                <Exchange
                  exchange={exchange}
                  agentName={agent.name}
                  conversation={conversation}
                  act={act}
                  state={exchange === last ? state : undefined}
                />
              </li>
            ))}
          </ol>
        </div>
      </div>
      <Announcer exchange={last} />
      <div className="composer-dock">
        <Composer onSend={(text) => conversation.send(text)} busy={phase !== 'idle'} />
      </div>
    </section>
  );
}

interface IExchangeProps {
  exchange: IExchange;
  agentName: string;
  conversation: IConversation;
  /** Does something whose control may disappear. */
  act: (action: () => void) => void;
  /** Only for the newest exchange, the one that can still change. */
  state?: IConversationState;
}

function Exchange({ exchange, agentName, conversation, act, state }: IExchangeProps) {
  const { t } = useChatWords();
  const { turn, failure, text } = exchange;
  const confirming = state?.phase === 'confirm' && turn?.draft;
  return (
    <>
      <p className="said">
        <span className="hidden">{t('chat.you')}: </span>
        {text}
      </p>
      {!failure && <Steps turn={turn} />}
      {confirming && (
        <MessageCard
          key={turn.id}
          agentName={agentName}
          draft={confirming}
          sending={state.deciding}
          failure={state.decisionFailure}
          onDecide={(decision) => act(() => conversation.decide(decision))}
        />
      )}
      {turn?.status === 'done' && turn.reply && <Reply text={turn.reply} />}
      {failure && (
        <div className="failed">
          <Problem failure={failure} />
          {state && NEEDS_NEW.has(failure) && (
            <button
              type="button"
              className="text-button"
              onClick={() => act(() => conversation.startOver())}
            >
              {t('common.startOver')}
            </button>
          )}
          {state && !NEEDS_NEW.has(failure) && !NEEDS_TOMORROW.has(failure) && (
            <button
              type="button"
              className="text-button"
              onClick={() => act(() => conversation.retry())}
            >
              {t('chat.sendAgain')}
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** Says each answer once to a screen reader, without reading the steps or repeating on a reload. */
function Announcer({ exchange }: { exchange?: IExchange }) {
  const { t } = useChatWords();
  const region = useRef<HTMLDivElement>(null);
  const seen = useRef(exchange?.turn?.status === 'done' ? exchange.key : -1);
  const { key, turn, failure } = exchange ?? {};
  useEffect(() => {
    if (!region.current || key === undefined) return;
    if (turn?.status === 'confirm') region.current.textContent = t('chat.cardTitle');
    else if (failure) region.current.textContent = '';
    else if (turn?.status === 'done' && seen.current !== key) {
      seen.current = key;
      region.current.textContent = turn.reply ?? '';
    }
  }, [key, turn, failure, t]);
  return <div className="hidden" aria-live="polite" ref={region} />;
}
