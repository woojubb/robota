import { DEFAULT_MODEL_CALLS, type IAgentRunRequest } from './contract/agent-run.js';

/** Defaults that do not depend on the host's models, profiles or connections. */
export function runDefaults(request: IAgentRunRequest) {
  return {
    tools: request.tools ?? [],
    mcpServers: request.mcpServers ?? [],
    connections: request.connections ?? [],
    maxModelCalls: request.maxModelCalls ?? DEFAULT_MODEL_CALLS,
  };
}
