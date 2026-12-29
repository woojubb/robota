import type { IResourcePolicy } from '@robota-sdk/agent-platform';
import { runResourceMeters } from '@robota-sdk/agent-platform-robota/capability';

import { supply } from './supply.js';

/** An application can attest only to its own work, never to a provider cost or a user's project. */
export const hostedResources: IResourcePolicy = {
  supply,
  meters: runResourceMeters,
  accepts: (project, { service, action, unit, outcome }) => {
    if (project.ownerId !== undefined) return false;
    if (service === 'scheduler')
      return action === 'trigger' && unit === 'occurrence' && outcome === 'triggered';
    return (
      service === 'email' &&
      (action === 'reminder' || action === 'letter') &&
      unit === 'message' &&
      ['accepted', 'failed', 'cancelled', 'unknown'].includes(outcome)
    );
  },
};
