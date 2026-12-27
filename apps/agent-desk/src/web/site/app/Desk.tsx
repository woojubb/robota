import { LIMITS, type IAgentList, type IAgentSummary } from '../../../shared/contract';
import { call } from '../../api';
import { useWords } from '../../words';
import { Icon } from '../../ui/Icon';
import { Monogram, Problem } from '../../ui/kit';
import { Link } from '../Link';
import { agentPath } from '../router';
import { CreateAgent } from './CreateAgent';
import { Moved } from './Moved';
import { StateMark } from './StateMark';
import { useLoad, useTitle } from './hooks';

export function Desk() {
  const { t, dayStart } = useWords();
  const { data, failure, reload } = useLoad('agents', (signal) =>
    call<IAgentList>('GET', '/agents', { signal }),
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
      {data && data.messagesToday >= LIMITS.ownerMessagesPerDay && (
        <p className="notice">
          {t('desk.totalReached', { limit: LIMITS.ownerMessagesPerDay, time: dayStart() })}
        </p>
      )}
      {data && agents && (
        <>
          <Overview agents={agents} />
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
            <TotalRow list={data} />
          </div>
          <p className="aside">{t('desk.sooner')}</p>
          {full && <p className="aside">{t('desk.full', { limit: LIMITS.agentsPerOwner })}</p>}
        </>
      )}
      <Moved />
    </main>
  );
}

function Overview({ agents }: { agents: IAgentSummary[] }) {
  const { t, number } = useWords();
  const live = agents.filter((agent) => agent.published && !agent.suspended);
  const unread = agents.reduce((sum, agent) => sum + agent.unreadMessages, 0);
  return (
    <dl className="agent-summary">
      <div>
        <dt>{t('site.agents')}</dt>
        <dd>{number(agents.length)}</dd>
      </div>
      <div>
        <dt>{t('state.live')}</dt>
        <dd>{number(live.length)}</dd>
      </div>
      <div>
        <dt>{t('desk.unread')}</dt>
        <dd data-waiting={unread > 0 || undefined}>{number(unread)}</dd>
      </div>
    </dl>
  );
}

/** How many answers of a day's allowance are used, in numbers and as a line. */
function Today({ count, limit }: { count: number; limit: number }) {
  const { t } = useWords();
  return (
    <span role="cell" className="today">
      <span className="cell-label">{t('desk.today')}</span>
      <span>{t('desk.todayOf', { count, limit })}</span>
      <span className="gauge" aria-hidden="true">
        <i style={{ width: `${Math.min(1, count / limit) * 100}%` }} />
      </span>
    </span>
  );
}

/** Visitors are refused because of this sum too, so it stands where an agent's own count does. */
function TotalRow({ list }: { list: IAgentList }) {
  const { t } = useWords();
  const listed = list.agents.reduce((sum, agent) => sum + agent.messagesToday, 0);
  return (
    <div role="row" className="total-row">
      <span role="cell">
        {t('desk.total')}
        {list.messagesToday > listed && <span className="aside">{t('desk.totalDeleted')}</span>}
      </span>
      <Today count={list.messagesToday} limit={LIMITS.ownerMessagesPerDay} />
    </div>
  );
}

function AgentRow({ agent }: { agent: IAgentSummary }) {
  const { t, number } = useWords();
  return (
    <div role="row" className="agent-row">
      <span role="cell" className="agent-cell">
        <Monogram name={agent.name} accent={agent.accent} />
        <Link href={agentPath(agent.id)} className="agent-link">
          {agent.name}
        </Link>
      </span>
      <span role="cell">
        <StateMark agent={agent} />
      </span>
      <Today count={agent.messagesToday} limit={LIMITS.agentMessagesPerDay} />
      <span role="cell" className="unread">
        <span className="cell-label">{t('desk.unread')}</span>
        <Link
          className="inbox-link"
          href={agentPath(agent.id, 'messages')}
          aria-label={`${agent.name} · ${t('desk.unread')} ${number(agent.unreadMessages)}`}
        >
          <Icon name="envelope" />
          {agent.unreadMessages > 0 ? (
            <strong>{number(agent.unreadMessages)}</strong>
          ) : (
            <span className="soft">{t('desk.none')}</span>
          )}
        </Link>
      </span>
    </div>
  );
}
