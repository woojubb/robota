import { Reply } from '../../chat/Reply';
import { LIMITS, type IConversationDetail, type IConversationPage } from '../../../shared/contract';
import { call } from '../../api';
import { useWords } from '../../words';
import { Icon } from '../../ui/Icon';
import { Problem } from '../../ui/kit';
import { Link } from '../Link';
import { agentPath, useAddress } from '../router';
import type { ITabProps } from './tab-props';
import { useLoad, useRequest } from './hooks';

export function ConversationsTab({ agent }: ITabProps) {
  const { search } = useAddress();
  const chosen = new URLSearchParams(search).get('c');
  const path = `/agents/${encodeURIComponent(agent.id)}/conversations`;
  return chosen ? (
    <Transcript agentId={agent.id} path={`${path}/${encodeURIComponent(chosen)}`} />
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

function Transcript({ agentId, path }: { agentId: string; path: string }) {
  const { t, when } = useWords();
  const { data, failure } = useLoad(path, (signal) =>
    call<IConversationDetail>('GET', path, { signal }),
  );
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
        <ol className="transcript">
          {data.turns.map((turn, index) => (
            <li key={index}>
              <p className="said">
                <span className="hidden">{t('conversations.visitor')}: </span>
                {turn.text}
              </p>
              <time dateTime={turn.at}>{when(turn.at)}</time>
              {turn.reply ? (
                <Reply text={turn.reply} />
              ) : (
                <p className="soft">{t('conversations.noReply')}</p>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
