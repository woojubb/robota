import { useEffect, useRef } from 'react';

import type { ILeftMessage } from '../../../shared/contract';
import { call } from '../../api';
import { useWords } from '../../words';
import { Problem } from '../../ui/kit';
import { Link } from '../Link';
import { agentPath } from '../router';
import type { ITabProps } from './AgentPage';
import { contactLink } from './contact-link';
import { useLoad, useRemovals, useRequest } from './hooks';

export function MessagesTab({ agent, onChange }: ITabProps) {
  const { t } = useWords();
  const path = `/agents/${encodeURIComponent(agent.id)}/messages`;
  const { data, failure, reload, set } = useLoad(path, (signal) =>
    call<{ messages: ILeftMessage[] }>('GET', path, { signal }),
  );
  const marking = useRequest();
  const removals = useRemovals(async (id, leaving) => {
    await call('DELETE', `${path}/${encodeURIComponent(id)}`, { keepalive: leaving });
    set((now) => ({ messages: now.messages.filter((message) => message.id !== id) }));
  });
  const messages = data?.messages;
  const unread = messages?.filter(({ read, id }) => !read && !removals.removed.includes(id)).length;

  // The number beside the tab follows this list, which is newer than the agent.
  const report = useRef(onChange);
  report.current = onChange;
  useEffect(() => {
    if (unread !== undefined) report.current({ unreadMessages: unread });
  }, [unread]);

  const markRead = (id: string) =>
    marking.run(async () => {
      await call('PUT', `${path}/${encodeURIComponent(id)}/read`, { body: {} });
      set((now) => ({
        messages: now.messages.map((other) => (other.id === id ? { ...other, read: true } : other)),
      }));
    });
  const row = (message: ILeftMessage) =>
    removals.removed.includes(message.id) ? (
      <li key={message.id} className="removed" role="status">
        <span>{t('messages.deleted', { name: message.name || t('messages.noName') })}</span>
        <button type="button" className="text-button" onClick={() => removals.undo(message.id)}>
          {t('agent.undo')}
        </button>
      </li>
    ) : (
      <Message
        key={message.id}
        message={message}
        agentId={agent.id}
        onRead={() => void markRead(message.id)}
        onDelete={() => removals.start(message.id)}
      />
    );
  const groups = [
    { name: 'unread', list: messages?.filter(({ read }) => !read) ?? [] },
    { name: 'read', list: messages?.filter(({ read }) => read) ?? [] },
  ] as const;

  return (
    <section className="tab">
      <div className="tab-intro">
        <h2>{t('messages.title')}</h2>
        {messages && messages.length > 0 && <p>{t('messages.lede')}</p>}
      </div>
      {failure && (
        <div className="failed">
          <Problem failure={failure} />
          <button type="button" className="text-button" onClick={reload}>
            {t('common.tryAgain')}
          </button>
        </div>
      )}
      {(marking.failure ?? removals.failure) && (
        <Problem failure={marking.failure ?? removals.failure} />
      )}
      {!messages && !failure && (
        <p className="waiting" role="status">
          {t('common.loading')}
        </p>
      )}
      {messages?.length === 0 && (
        <p className="empty">{t(agent.takesMessages ? 'messages.empty' : 'messages.emptyOff')}</p>
      )}
      {groups.map(
        ({ name, list }) =>
          list.length > 0 && (
            <div key={name} className="group">
              <h3 className="group-title">{t(`messages.${name}`)}</h3>
              <ul className="rows">{list.map(row)}</ul>
            </div>
          ),
      )}
    </section>
  );
}

interface IMessageProps {
  message: ILeftMessage;
  agentId: string;
  onRead: () => void;
  onDelete: () => void;
}

function Message({ message, agentId, onRead, onDelete }: IMessageProps) {
  const { t, when } = useWords();
  const link = contactLink(message.contact);
  const name = message.name || t('messages.noName');
  return (
    <li className={message.read ? 'message' : 'message unread'}>
      <div className="message-head">
        <h4>{name}</h4>
        <time dateTime={message.createdAt}>{when(message.createdAt)}</time>
      </div>
      <p className="message-contact">
        {link ? (
          <a href={link}>{message.contact}</a>
        ) : (
          message.contact || <span className="soft">{t('messages.noContact')}</span>
        )}
      </p>
      <p className="message-note">{message.note}</p>
      <div className="row-actions">
        {!message.read && (
          <button type="button" className="text-button" onClick={onRead}>
            {t('messages.markRead')}
          </button>
        )}
        <Link
          className="text-button"
          href={`${agentPath(agentId, 'conversations')}?c=${encodeURIComponent(message.conversationId)}`}
        >
          {t('messages.conversation')}
        </Link>
        <button type="button" className="text-button danger" onClick={onDelete}>
          {t('agent.delete')}
        </button>
      </div>
    </li>
  );
}
