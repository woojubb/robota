import type { IAIProvider, TSideCall } from '@robota-sdk/agent-core';

/**
 * A side-call port that asks the provider named in the request and observes nothing. It is for
 * tests of what asks through the port; how a call is observed is tested against a real session.
 */
export const directSideCall: TSideCall = async (_purpose, request) => {
  if (request.provider === undefined) throw new Error('The test port needs the provider named');
  return (request.provider as IAIProvider).chat(request.messages, request.options);
};
