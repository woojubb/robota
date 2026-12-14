import { ConversationAgent, readProviderCallObservation } from '@robota-sdk/agent-core';

import type {
  IAIProvider,
  TProviderCallObservation,
  TSideCall,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

const OWN_PROVIDER: IAIProvider = {
  name: 'own-provider',
  version: '1',
  chat: async (): Promise<TUniversalMessage> => {
    throw new Error('the port under test asked the agent’s own provider');
  },
  generateResponse: async () => ({ content: '' }),
  supportsTools: () => false,
  validateConfig: () => true,
} as unknown as IAIProvider;

/**
 * The side-call port of a real agent, with the observations it delivers collected. Tests of what
 * asks through the port use it, so the call crosses the same path the session's does.
 */
export function createSideCallPort(own: IAIProvider = OWN_PROVIDER): {
  sideCall: TSideCall;
  observations: TProviderCallObservation[];
} {
  const agent = new ConversationAgent({
    name: 'side-call-port',
    aiProviders: [own],
    defaultModel: { provider: own.name, model: 'port-model' },
    logging: { enabled: false },
  });
  const observations: TProviderCallObservation[] = [];
  return {
    observations,
    sideCall: (purpose, request) =>
      agent.sideCall(purpose, {
        ...request,
        onExecutionEvent: (event, data) => {
          if (event !== 'provider_call_completed') return;
          const observation = readProviderCallObservation(data);
          if (observation !== undefined) observations.push(observation);
        },
      }),
  };
}
