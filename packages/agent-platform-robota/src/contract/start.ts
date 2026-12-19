import type {
  ISubmitRunBody,
  IWaitOptions,
  PlatformClient,
} from '@robota-sdk/agent-platform/client';

import { AGENT_RUN, type IAgentRunRequest, type IAgentRunResult } from './agent-run.js';
import type { TAgentRun } from './read.js';

/**
 * Starts an agent run and waits until it is over. `options.answer` carries its tool calls out
 * (`askedOf`, `answerWith`); without it the run is given back when it calls the first ones.
 */
export function startAgentRun(
  client: Pick<PlatformClient, 'runToCompletion'>,
  runId: string,
  request: IAgentRunRequest,
  {
    timeoutMs,
    answer,
    ...about
  }: IWaitOptions & Pick<ISubmitRunBody, 'previousRunId' | 'endUserId'> = {},
): Promise<TAgentRun> {
  return client.runToCompletion<IAgentRunResult>(
    runId,
    { capability: AGENT_RUN, request, ...about },
    { ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(answer ? { answer } : {}) },
  );
}
