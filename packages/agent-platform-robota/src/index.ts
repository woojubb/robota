/**
 * Robota capabilities for `@robota-sdk/agent-platform`: `agent.run@1`, an agent loop that calls its
 * caller's tools and the project's MCP servers, `agent.turn@1`, one model turn, each with a
 * deterministic stand-in for tests and trials; the `mcp` connection kind, `mcp.tools@1`, which lists
 * a connection's tools, and `mcp.sign-in@1`, which finishes a sign-in whose client has a secret. `./capability` holds the capabilities alone, for a gateway
 * that offers them without bundling the SDK.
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
import {
  createAgentRunCapability,
  type IAgentRunOptions,
  type IProjectWebLimits,
} from './agent-run.js';
import { FixtureAgentRun, FixtureAgentTurn } from './fixture-executor.js';
import { createMcpSignInCapability, createMcpToolsCapability } from './mcp-connection.js';
import { McpSignInExecutor } from './mcp-sign-in.js';
import { McpToolsExecutor } from './mcp-tools.js';
import { RobotaAgentRun, type IRobotaAgentRunConfig } from './robota-agent-run.js';
import { RobotaAgentTurn, type IRobotaAgentTurnConfig } from './robota-executor.js';

export * from './agent-run.js';
export { createAgentProfileKind } from './agent-profile.js';
export * from './agent-turn.js';
export * from './mcp-connection.js';
export { MCP_SIGN_IN, OAUTH_SECRET, mcpSignIn, type IMcpSignInOptions } from './mcp-oauth.js';
export { McpSignInExecutor } from './mcp-sign-in.js';
export { egressFetch } from './egress-fetch.js';
export { isInternalName, pageAddress } from './contract/page-address.js';
export * from './web-access.js';
export { runResourceMeters } from './resource-usage.js';
export * from './lookup-router.js';
export { McpToolsExecutor } from './mcp-tools.js';
export { FixtureAgentRun, FixtureAgentTurn } from './fixture-executor.js';
export { RobotaAgentRun, type IRobotaAgentRunConfig } from './robota-agent-run.js';
export { RobotaAgentTurn, type IRobotaAgentTurnConfig } from './robota-executor.js';

/** `agent.turn@1` with its Robota executor, ready for a host that also executes. */
export function agentTurn(
  options: IAgentTurnOptions & { provider: IRobotaAgentTurnConfig },
): ICapabilityBinding {
  return defineBinding(createAgentTurnCapability(options), new RobotaAgentTurn(options.provider));
}

/** `agent.turn@1` answered by the deterministic stand-in: no provider, no cost. */
export function fixtureAgentTurn(delayMs = 0): ICapabilityBinding {
  return defineBinding(
    createAgentTurnCapability({ models: ['fixture-echo'], defaultModel: 'fixture-echo' }),
    new FixtureAgentTurn(delayMs),
  );
}

/** Run one agent turn through the public client and wait for it, typed. */
export function runAgentTurn(client: PlatformClient, runId: string, request: IAgentTurnRequest) {
  return client.runToCompletion<IAgentTurnResult>(runId, { capability: AGENT_TURN, request });
}

/** `agent.run@1` with its Robota executor, ready for a host that also executes. */
export function agentRun(
  options: IAgentRunOptions & { provider: Omit<IRobotaAgentRunConfig, 'projectWeb'> },
): ICapabilityBinding {
  const projectWeb = options.provider.web ? options.projectWeb : undefined;
  return defineBinding(
    createAgentRunCapability({
      ...options,
      projectWeb,
      browserConfigured: !!options.provider.web?.browser,
      forecast: !!options.provider.forecast,
      observation: !!options.provider.observation,
    }),
    new RobotaAgentRun({
      ...options.provider,
      projectWeb,
    }),
  );
}

/** `agent.run@1` answered by the deterministic stand-in, with a web of its own: no provider, no cost. */
export function fixtureAgentRun(delayMs = 0, projectWeb?: IProjectWebLimits): ICapabilityBinding {
  return defineBinding(
    createAgentRunCapability({
      models: ['fixture-echo'],
      defaultModel: 'fixture-echo',
      web: 'operator-projects',
      projectWeb,
      browserConfigured: false,
      forecast: true,
      observation: true,
    }),
    new FixtureAgentRun(delayMs, projectWeb),
  );
}

/** `mcp.tools@1` with its executor; `mcpEgress` is the same network an agent run reaches MCP servers through. */
export function mcpTools(mcpEgress: IRobotaAgentRunConfig['mcpEgress']): ICapabilityBinding {
  return defineBinding(createMcpToolsCapability(), new McpToolsExecutor(mcpEgress));
}

/** `mcp.sign-in@1` with its executor, on the network `mcp.tools@1` uses. */
export function mcpSignInExchange(
  mcpEgress: IRobotaAgentRunConfig['mcpEgress'],
): ICapabilityBinding {
  return defineBinding(createMcpSignInCapability(), new McpSignInExecutor(mcpEgress));
}
