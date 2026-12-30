import type { IAgentDefinition } from '../agents/agent-definition-types.js';
import type { ISubagentSpawnRequest } from '@robota-sdk/agent-interface/execution';

export interface ISubagentRoster {
  customAgentRegistry?: (name: string) => IAgentDefinition | undefined;
  /**
   * Injectable built-in agent set, consulted after `customAgentRegistry` and before
   * `agentDefinitions`. A type it does not name is looked up in `agentDefinitions` next, so it
   * removes no built-in that roster holds. After that the child-process runner fails, and the
   * in-process runner falls back to `BUILT_IN_AGENTS`.
   */
  builtInAgents?: readonly IAgentDefinition[];
  /**
   * The PARENT's resolved agent roster — discovered definitions merged over the built-in tier.
   *
   * The agent axis. A runner in another process does not resolve an unknown type by importing
   * `getBuiltInAgent` from this package's barrel: that is the "compose from imported defaults
   * instead of from the product" shape the provider and tool axes avoid too.
   * The parent already knows the answer — `buildAgentRuntime` computes this list —
   * so carrying it is what lets the child stop asking the framework.
   *
   * Consulted AFTER `customAgentRegistry` and `builtInAgents`, by both runners. Absent ⇒ the
   * composition root offered no roster; `agent-subagent-runner` then fails closed rather than
   * silently resolving against a set the product never chose, while the in-process runner — which
   * lives in the package that OWNS the built-ins — falls back to them.
   */
  agentDefinitions?: readonly IAgentDefinition[];
}

/** Resolve the parent's roster before applying request overrides. Only a host may add a fallback. */
export function resolveSubagentDefinition(
  request: Pick<
    ISubagentSpawnRequest,
    'agentType' | 'model' | 'effort' | 'allowedTools' | 'disallowedTools'
  >,
  deps: ISubagentRoster,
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
