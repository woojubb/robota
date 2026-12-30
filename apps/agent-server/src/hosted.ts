import {
  type IAgentRunOptions,
  agentRunOffer,
  agentTurnOffer,
  createMcpConnectionKind,
  createAgentProfileKind,
  mcpSignInOffer,
  mcpToolsOffer,
} from '@robota-sdk/agent-platform-robota/capability';
import rates from './supply-rates.json' with { type: 'json' };
import type { webOffer } from './web-offer.js';

export const hostedDirectory = {
  lockConnectionKinds: true,
  maxProjectsPerAccount: rates.limits.projectsPerAccount,
  memberLimits: {
    maxConcurrentRuns: rates.limits.free.project.concurrent,
    dailyUnitLimit: rates.limits.free.project.units,
  },
};

/** The executor owns credentials. A run it cannot serve settles as unavailable. */
export function hostedCapabilities(options: IAgentRunOptions) {
  const available = () => true;
  return [
    agentRunOffer(options, available),
    agentTurnOffer({ models: options.models, defaultModel: options.defaultModel }, available),
    mcpToolsOffer(available),
    mcpSignInOffer(available),
  ];
}

/** The runtime supplies the sign-in transport appropriate to its network. */
export function hostedConnections(
  web: ReturnType<typeof webOffer>,
  clientName: string,
  send: typeof fetch,
) {
  return [
    createAgentProfileKind(web),
    createMcpConnectionKind({ signIn: { fetch: send, clientName } }),
  ];
}
