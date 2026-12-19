import { createExecutorHost, httpDataLink } from '@robota-sdk/agent-platform';
import { createNodeHttpEgress } from '@robota-sdk/agent-mcp/node';
import {
  agentRun,
  agentTurn,
  fixtureAgentRun,
  fixtureAgentTurn,
  mcpSignInExchange,
  mcpTools,
} from '@robota-sdk/agent-platform-robota';

import type { IServerConfig } from './config.js';
import { providerFactory, type IPatience } from './provider.js';
import { report, type IComposed } from './serve.js';

// MCP servers are reached only through the Node egress, which refuses private destinations.
export const mcpEgress = () => createNodeHttpEgress();

/**
 * The agent loop, the single model turn, the MCP tool listing and the sign-in exchange; the first two
 * on the provider or on their deterministic stand-ins.
 */
export function bindings(config: IServerConfig, patience?: IPatience) {
  const mcp = [mcpTools(mcpEgress), mcpSignInExchange(mcpEgress)];
  if (config.executor === 'fixture')
    return [
      fixtureAgentRun(config.fixtureDelayMs),
      fixtureAgentTurn(config.fixtureDelayMs),
      ...mcp,
    ];
  const models = { models: config.models, defaultModel: config.defaultModel };
  const createProvider = providerFactory(config, patience);
  const provider = createProvider ? { createProvider } : {};
  return [
    agentRun({ ...models, provider: { ...provider, mcpEgress } }),
    agentTurn({ ...models, provider }),
    ...mcp,
  ];
}

export function composeExecutor(config: IServerConfig): IComposed {
  return createExecutorHost({
    data: httpDataLink(config.dataUrl, config.dataToken),
    dispatchTokens: config.dispatchTokens,
    executors: bindings(config).map((binding) => binding.executor),
    report,
  });
}
