import type { IInProcessSubagentRunnerDeps } from './in-process-subagent-runner.js';
import type { IAgentDefinition } from '../agents/agent-definition-types.js';
import type { ISubagentSpawnRequest } from '@robota-sdk/agent-interface/execution';

/** Resolve the parent's roster before applying request overrides. Only a host may add a fallback. */
export function resolveSubagentDefinition(
  request: Pick<
    ISubagentSpawnRequest,
    'agentType' | 'model' | 'effort' | 'allowedTools' | 'disallowedTools'
  >,
  deps: Pick<
    IInProcessSubagentRunnerDeps,
    'customAgentRegistry' | 'builtInAgents' | 'agentDefinitions'
  >,
  fallback?: (name: string) => IAgentDefinition | undefined,
): IAgentDefinition | undefined {
  const { agentType } = request;
  const definition =
    deps.customAgentRegistry?.(agentType) ??
    deps.builtInAgents?.find((agent) => agent.name === agentType) ??
    deps.agentDefinitions?.find((agent) => agent.name === agentType) ??
    fallback?.(agentType);
  if (!definition) return undefined;
  return {
    ...definition,
    ...(request.model ? { model: request.model } : {}),
    ...(request.effort !== undefined ? { effort: request.effort } : {}),
    ...(request.allowedTools ? { tools: request.allowedTools } : {}),
    ...(request.disallowedTools ? { disallowedTools: request.disallowedTools } : {}),
  };
}
