/**
 * Robota capabilities for `@robota-sdk/agent-platform`: `agent.turn@1`, one agent turn on a Robota
 * session, with a deterministic stand-in for tests and trials.
 */
import type { ICapabilityBinding } from '@robota-sdk/agent-platform';
import type { ServerClient } from '@robota-sdk/agent-platform/client';

import {
  AGENT_TURN,
  createAgentTurnCapability,
  type IAgentTurnOptions,
  type IAgentTurnRequest,
  type IAgentTurnResult,
} from './agent-turn.js';
import { FixtureAgentTurn } from './fixture-executor.js';
import { RobotaAgentTurn, type IRobotaAgentTurnConfig } from './robota-executor.js';

export * from './agent-turn.js';
export { FixtureAgentTurn } from './fixture-executor.js';
export { RobotaAgentTurn, type IRobotaAgentTurnConfig } from './robota-executor.js';

/** `agent.turn@1` with its Robota executor, ready for a host's capability list. */
export function agentTurn(
  options: IAgentTurnOptions & { provider: IRobotaAgentTurnConfig },
): ICapabilityBinding {
  return {
    capability: createAgentTurnCapability(options),
    executor: new RobotaAgentTurn(options.provider),
  };
}

/** `agent.turn@1` answered by the deterministic stand-in: no provider, no cost. */
export function fixtureAgentTurn(delayMs = 0): ICapabilityBinding {
  return {
    capability: createAgentTurnCapability({
      models: ['fixture-echo'],
      defaultModel: 'fixture-echo',
    }),
    executor: new FixtureAgentTurn(delayMs),
  };
}

/** Run one agent turn through the public client and wait for it, typed. */
export function runAgentTurn(client: ServerClient, runId: string, request: IAgentTurnRequest) {
  return client.runToCompletion<IAgentTurnResult>(runId, { capability: AGENT_TURN, request });
}
