import type { IAgentView } from '../../../shared/contract';

/** What every tab of an agent's page is given. */
export interface ITabProps {
  agent: IAgentView;
  onChange: (change: Partial<IAgentView>) => void;
}
