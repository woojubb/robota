import type { IAgentSummary } from '../../../shared/contract';
import { useWords } from '../../words';

export function StateMark({ agent }: { agent: Pick<IAgentSummary, 'published' | 'suspended'> }) {
  const { t } = useWords();
  const state = agent.suspended ? 'down' : agent.published ? 'live' : 'draft';
  return <span className={`state ${state}`}>{t(`state.${state}`)}</span>;
}
