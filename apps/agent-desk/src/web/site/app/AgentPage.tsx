import { Action } from '@robota-sdk/product-design';
import { useEffect, useRef, useState } from 'react';

import type { IAgentView } from '../../../shared/contract';
import { call, tryPath, turnPort } from '../../api';
import { useWords } from '../../words';
import { Conversation } from '../../chat/Conversation';
import { useStartOver } from '../../chat/StartOver';
import { useConversation } from '../../chat/turn';
import { Icon } from '../../ui/Icon';
import { Monogram, Problem, Window } from '../../ui/kit';
import { Link } from '../Link';
import { AGENT_TABS, agentPath, type TAgentTab } from '../router';
import { ConversationsTab } from './ConversationsTab';
import { KnowledgeTab } from './KnowledgeTab';
import { MessagesTab } from './MessagesTab';
import { ProfileTab } from './ProfileTab';
import { ShareTab } from './ShareTab';
import { StateMark } from './StateMark';
import type { ITabProps } from './tab-props';
import { useDraftNames, useDropDrafts } from './drafts';
import { useLoad, useMedia, useTitle } from './hooks';

/** Where the try-out no longer fits beside the work; the same width as in `owner.css`. */
const NARROW = '(max-width: 63.99rem)';

export function AgentPage({ id, tab }: { id: string; tab: TAgentTab }) {
  const { t } = useWords();
  const loaded = useLoad(id, (signal) =>
    call<IAgentView>('GET', `/agents/${encodeURIComponent(id)}`, { signal }),
  );
  const agent = loaded.data;
  // Nothing can be saved to an agent that is gone.
  const drop = useDropDrafts();
  const gone = loaded.failure === 'not_found';
  useEffect(() => {
    if (gone) drop(`${id}/`);
  }, [gone, drop, id]);
  useTitle(agent && `${agent.name} · ${t(`agent.${tab}`)} · ${t('common.brand')}`);
  if (!agent)
    return (
      <main id="content" tabIndex={-1} className="page owner-page">
        {loaded.failure ? (
          <>
            <Problem failure={loaded.failure} />
            <p className="actions">
              <Link href="/app">{t('site.agents')}</Link>
              {loaded.failure !== 'not_found' && (
                <button type="button" className="text-button" onClick={loaded.reload}>
                  {t('common.tryAgain')}
                </button>
              )}
            </p>
          </>
        ) : (
          <p className="waiting" role="status">
            {t('common.loading')}
          </p>
        )}
      </main>
    );
  const onChange = (change: Partial<IAgentView>) => loaded.set((now) => ({ ...now, ...change }));
  return <Workbench agent={agent} tab={tab} onChange={onChange} />;
}

const TABS = {
  knowledge: KnowledgeTab,
  profile: ProfileTab,
  messages: MessagesTab,
  conversations: ConversationsTab,
  share: ShareTab,
} satisfies Record<TAgentTab, (props: ITabProps) => React.ReactNode>;

function Workbench({ agent, tab, onChange }: ITabProps & { tab: TAgentTab }) {
  const { t, number } = useWords();
  const narrow = useMedia(NARROW);
  const [trying, setTrying] = useState(false);
  // Held here, so the try-out goes on while the tabs change and while its sheet is closed.
  const tryOut = useConversation(() => turnPort(tryPath(agent.id)));
  const startOver = useStartOver(tryOut.conversation);
  const restart = tryOut.state.exchanges.length > 0 && (
    <>
      <button
        type="button"
        className="icon-button"
        onClick={startOver.ask}
        aria-label={t('common.startOver')}
        title={t('common.startOver')}
      >
        <Icon name="restart" />
      </button>
      {startOver.question}
    </>
  );
  const unsaved = useDraftNames(`${agent.id}/`);
  const unsavedIn = (name: TAgentTab) =>
    unsaved.some((draft) => draft.startsWith(`${agent.id}/${name}`));
  const chat = (
    <Conversation
      {...tryOut}
      agent={agent}
      intro={<p className="try-note">{t('tryOut.lede')}</p>}
      limitNote={
        <p className="aside">
          <Link href="/app">{t('tryOut.limitLink')}</Link>
        </p>
      }
    />
  );
  const Tab = TABS[tab];
  // On a phone the tabs are wider than the screen; the open one is the one to see.
  const tabs = useRef<HTMLElement>(null);
  useEffect(() => {
    const bar = tabs.current;
    const open = bar?.querySelector<HTMLElement>('[aria-current]');
    if (bar && open) bar.scrollLeft = open.offsetLeft - (bar.clientWidth - open.offsetWidth) / 2;
  }, [tab]);
  return (
    <div className="workbench page">
      <main id="content" tabIndex={-1}>
        <header className="agent-head">
          <Monogram name={agent.name} accent={agent.accent} />
          <h1>{agent.name}</h1>
          <StateMark agent={agent} />
          {agent.published && !agent.suspended ? (
            <a className="text-button" href={`/a/${agent.slug}`} target="_blank" rel="noopener">
              {t('agent.open')}
              <Icon name="open" />
            </a>
          ) : (
            !agent.suspended &&
            tab !== 'share' && (
              <Link className="text-button" href={agentPath(agent.id, 'share')}>
                {t('agent.publish')}
              </Link>
            )
          )}
        </header>
        {agent.suspended && <p className="notice danger">{t('agent.suspended')}</p>}
        <nav className="tabs" ref={tabs} aria-label={t('agent.tabs')}>
          {AGENT_TABS.map((name) => (
            <Link
              key={name}
              href={agentPath(agent.id, name)}
              aria-current={name === tab ? 'page' : undefined}
            >
              {t(`agent.${name}`)}
              {name === 'messages' && agent.unreadMessages > 0 && (
                <span className="badge">{number(agent.unreadMessages)}</span>
              )}
              {unsavedIn(name) && (
                <span className="unsaved">
                  {' '}
                  <span className="hidden">{t('agent.unsaved')}</span>
                </span>
              )}
            </Link>
          ))}
        </nav>
        <Tab agent={agent} onChange={onChange} />
      </main>
      {narrow ? (
        <>
          <div className="try-bar">
            <Action
              variant="primary"
              size="lg"
              label={t('tryOut.open')}
              onClick={() => setTrying(true)}
            />
          </div>
          {trying && (
            <Window
              className="sheet"
              title={t('tryOut.title')}
              action={restart}
              onClose={() => setTrying(false)}
            >
              <div className="sheet-chat" data-accent={agent.accent}>
                {chat}
              </div>
            </Window>
          )}
        </>
      ) : (
        <aside className="try-out" data-accent={agent.accent} aria-label={t('tryOut.title')}>
          <div className="try-head">
            <h2>{t('tryOut.title')}</h2>
            {restart}
          </div>
          {chat}
        </aside>
      )}
    </div>
  );
}
