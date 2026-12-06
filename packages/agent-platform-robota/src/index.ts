/**
 * Robota capabilities for `@robota-sdk/agent-platform`: `agent.turn@1`, one agent turn on a Robota
 * session, with a deterministic stand-in for tests and trials. `./capability` holds the capability
 * alone, for a gateway that offers it without bundling the SDK.
 */
import { defineBinding, type ICapabilityBinding } from '@robota-sdk/agent-platform';
import type { PlatformClient } from '@robota-sdk/agent-platform/client';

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

/** `agent.turn@1` with its Robota executor, ready for a host that also executes. */
export function agentTurn(
  options: IAgentTurnOptions & { provider: IRobotaAgentTurnConfig },
): ICapabilityBinding {
  return defineBinding(
    createAgentTurnCapability(options),
    new RobotaAgentTurn(options.provider),
  ) as ICapabilityBinding;
}

/** `agent.turn@1` answered by the deterministic stand-in: no provider, no cost. */
export function fixtureAgentTurn(delayMs = 0): ICapabilityBinding {
  return defineBinding(
    createAgentTurnCapability({ models: ['fixture-echo'], defaultModel: 'fixture-echo' }),
    new FixtureAgentTurn(delayMs),
  ) as ICapabilityBinding;
}

/** Run one agent turn through the public client and wait for it, typed. */
export function runAgentTurn(client: PlatformClient, runId: string, request: IAgentTurnRequest) {
  return client.runToCompletion<IAgentTurnResult>(runId, { capability: AGENT_TURN, request });
}
