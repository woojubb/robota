import { useState } from 'react';

import {
  LIMITS,
  type IAgentView,
  type IConversationDetail,
  type IConversationPage,
  type IConversationTurn,
  type TErrorCode,
} from '../../../shared/contract';
import { call } from '../../api';
import { Reply } from '../../chat/Reply';
import { Steps } from '../../chat/Steps';
import { useWords } from '../../words';
import { Icon } from '../../ui/Icon';
import { Ask, Problem } from '../../ui/kit';
import { Link } from '../Link';
import { agentPath, navigate, useAddress } from '../router';
import type { ITabProps } from './tab-props';
import { useLoad, useRequest } from './hooks';

export function ConversationsTab({ agent, onChange }: ITabProps) {
  const { search } = useAddress();
  const chosen = new URLSearchParams(search).get('c');
  const path = `/agents/${encodeURIComponent(agent.id)}/conversations`;
  return chosen ? (
    <Transcript
      agentId={agent.id}
      path={`${path}/${encodeURIComponent(chosen)}`}
      onChange={onChange}
    />
  ) : (
    <List agentId={agent.id} path={path} />
  );
}

function List({ agentId, path }: { agentId: string; path: string }) {
  const { t, many, when } = useWords();
  const { data, failure, reload, set } = useLoad(path, (signal) =>
    call<IConversationPage>('GET', path, { signal }),
  );
  const more = useRequest();
  const showMore = (before: string) =>
    more.run(async () => {
      const page = await call<IConversationPage>(
        'GET',
        `${path}?before=${encodeURIComponent(before)}`,
      );
      set((now) => ({ ...page, conversations: [...now.conversations, ...page.conversations] }));
    });
  return (
    <section className="tab">
      <div className="tab-intro">
        <h2>{t('conversations.title')}</h2>
        <p>{t('conversations.lede', { days: LIMITS.conversationDays })}</p>
      </div>
      {failure && (
        <div className="failed">
          <Problem failure={failure} />
          <button type="button" className="text-button" onClick={reload}>
            {t('common.tryAgain')}
          </button>
        </div>
      )}
      {!data && !failure && (
        <p className="waiting" role="status">
          {t('common.loading')}
        </p>
      )}
      {data?.conversations.length === 0 && <p className="empty">{t('conversations.empty')}</p>}
      {data && data.conversations.length > 0 && (
        <ul className="rows">
          {data.conversations.map((item) => (
            <li key={item.id} className="conversation-row">
              <Link
                href={`${agentPath(agentId, 'conversations')}?c=${encodeURIComponent(item.id)}`}
              >
                {item.opening}
              </Link>
              <p>
                <span>{many('conversations.count', item.messages)}</span>
                <time dateTime={item.lastAt}>{when(item.lastAt)}</time>
              </p>
            </li>
          ))}
        </ul>
      )}
      {more.failure && <Problem failure={more.failure} />}
      {data?.next && (
        <button
          type="button"
          className="button quiet"
          disabled={more.pending}
          onClick={() => void showMore(data.next!)}
        >
          {t('conversations.more')}
        </button>
      )}
    </section>
  );
}

interface ITranscriptProps {
  agentId: string;
  path: string;
  onChange: ITabProps['onChange'];
}

function Transcript({ agentId, path, onChange }: ITranscriptProps) {
  const { t } = useWords();
  const { data, failure } = useLoad(path, (signal) =>
    call<IConversationDetail>('GET', path, { signal }),
  );
  const [asking, setAsking] = useState(false);
  const erasing = useRequest();
  const erase = async () => {
    const done = await erasing.run(async () => {
      await call('DELETE', path);
      return true;
    });
    if (!done) return;
    navigate(agentPath(agentId, 'conversations'), { replace: true });
    // The messages left in it went with it, so the number of new ones may be another.
    call<IAgentView>('GET', `/agents/${encodeURIComponent(agentId)}`).then(
      ({ unreadMessages }) => onChange({ unreadMessages }),
      () => undefined,
    );
  };
  return (
    <section className="tab">
      <p>
        <Link className="text-button" href={agentPath(agentId, 'conversations')}>
          <Icon name="back" />
          {t('conversations.back')}
        </Link>
      </p>
      {failure && <Problem failure={failure} />}
      {!data && !failure && (
        <p className="waiting" role="status">
          {t('common.loading')}
        </p>
      )}
      {data && (
        <>
          <ol className="transcript">
            {data.turns.map((turn, index) => (
              <li key={index}>
                <Turn turn={turn} />
              </li>
            ))}
          </ol>
          <p>
            <button type="button" className="text-button danger" onClick={() => setAsking(true)}>
              {t('conversations.delete')}
            </button>
          </p>
        </>
      )}
      {asking && (
        <Ask
          title={t('conversations.deleteTitle')}
          text={
            <>
              {t('conversations.deleteText')} {t('agent.deleteCopies')}
            </>
          }
          stay={t('conversations.deleteKeep')}
          go={t('conversations.deleteGo')}
          pending={erasing.pending}
          failure={erasing.failure}
          onStay={() => setAsking(false)}
          onGo={() => void erase()}
        />
      )}
    </section>
  );
}

/** Why a question got no answer, told to the owner long after; anything else went wrong with us. */
const REASONS = [
  'busy',
  'agent_daily_limit',
  'visitor_daily_limit',
  'service_daily_limit',
  'paused',
] as const;
const reasonOf = (error: TErrorCode) => REASONS.find((code) => code === error) ?? 'unavailable';

function Turn({ turn }: { turn: IConversationTurn }) {
  const { t, when } = useWords();
  const { text, reply, cut, steps, error, at } = turn;
  return (
    <>
      <p className="said">
        <span className="hidden">{t('conversations.visitor')}: </span>
        {text}
      </p>
      <time dateTime={at}>{when(at)}</time>
      <Steps
        turn={{ status: 'done', steps }}
        message={(sent) => t(sent ? 'conversations.messageSent' : 'conversations.messageNotSent')}
      />
      {reply && <Reply text={reply} />}
      {cut && <p className="soft">{t('conversations.cut')}</p>}
      {!reply && (
        <p className="soft">
          {t('conversations.noReply')} {error && t(`conversations.errors.${reasonOf(error)}`)}
        </p>
      )}
    </>
  );
}
