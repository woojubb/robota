import { LIMITS, type IAgentSummary } from '../../../shared/contract';
import { call } from '../../api';
import { useWords } from '../../words';
import { Icon } from '../../ui/Icon';
import { Monogram, Problem } from '../../ui/kit';
import { Link } from '../Link';
import { agentPath } from '../router';
import { CreateAgent } from './CreateAgent';
import { StateMark } from './StateMark';
import { useLoad, useTitle } from './hooks';

export function Desk() {
  const { t } = useWords();
  const { data, failure, reload } = useLoad('agents', (signal) =>
    call<{ agents: IAgentSummary[] }>('GET', '/agents', { signal }),
  );
  useTitle(`${t('desk.title')} · ${t('common.brand')}`);
  const agents = data?.agents;
  // Nothing to look at yet: the first thing to do is the page.
  if (agents?.length === 0) return <CreateAgent first />;
  const full = (agents?.length ?? 0) >= LIMITS.agentsPerOwner;
  return (
    <main id="content" tabIndex={-1} className="page owner-page">
      <div className="title-row">
        <h1>{t('desk.title')}</h1>
        {agents && !full && (
          <Link className="button" href="/app/new">
            <Icon name="plus" />
            {t('desk.make')}
          </Link>
        )}
      </div>
      {failure && (
        <div className="failed">
          <Problem failure={failure} />
          <button type="button" className="text-button" onClick={reload}>
            {t('common.tryAgain')}
          </button>
        </div>
      )}
      {!agents && !failure && (
        <p className="waiting" role="status">
          {t('common.loading')}
        </p>
      )}
      {agents && (
        <>
          <div className="agents" role="table" aria-label={t('desk.title')}>
            <div role="row" className="agents-head">
              <span role="columnheader">{t('desk.agent')}</span>
              <span role="columnheader">{t('desk.state')}</span>
              <span role="columnheader">{t('desk.today')}</span>
              <span role="columnheader">{t('desk.unread')}</span>
            </div>
            {agents.map((agent) => (
              <AgentRow key={agent.id} agent={agent} />
            ))}
          </div>
          {full && <p className="aside">{t('desk.full', { limit: LIMITS.agentsPerOwner })}</p>}
        </>
      )}
    </main>
  );
}

function AgentRow({ agent }: { agent: IAgentSummary }) {
  const { t, number } = useWords();
  const used = Math.min(1, agent.messagesToday / LIMITS.agentMessagesPerDay);
  return (
    <div role="row" className="agent-row">
      <span role="cell" className="agent-cell">
        <Monogram name={agent.name} accent={agent.accent} />
        <Link
          href={agentPath(agent.id, agent.unreadMessages > 0 ? 'messages' : 'knowledge')}
          className="agent-link"
        >
          {agent.name}
        </Link>
      </span>
      <span role="cell">
        <StateMark agent={agent} />
      </span>
      <span role="cell" className="today">
        <span className="cell-label">{t('desk.today')}</span>
        <span>
          {t('desk.todayOf', { count: agent.messagesToday, limit: LIMITS.agentMessagesPerDay })}
        </span>
        <span className="gauge" aria-hidden="true">
          <i style={{ width: `${used * 100}%` }} />
        </span>
      </span>
      <span role="cell" className="unread">
        <span className="cell-label">{t('desk.unread')}</span>
        {agent.unreadMessages > 0 ? (
          <strong>{number(agent.unreadMessages)}</strong>
        ) : (
          <span className="soft">{t('desk.none')}</span>
        )}
      </span>
    </div>
  );
}
