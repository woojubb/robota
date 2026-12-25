/**
 * Fork skill execution helpers for InteractiveSession.
 *
 * Standalone functions for running skills in forked agent sessions.
 */

import { getBuiltInAgent } from '../agents/built-in-agents.js';
import { createSubagentSession } from '../assembly/create-subagent-session.js';
import { ForkExecutionUnavailableError } from '../commands/fork-execution-unavailable-error.js';
import { retrieveAgentToolDeps } from '../tools/agent-tool.js';
import {
  parentConfigWithEffectiveRules,
  subagentCommandSandbox,
} from '../subagents/in-process-subagent-runner.js';

import type { IAgentDefinition } from '../agents/agent-definition-types.js';
import type { IForkExecutionOptions } from '../commands/index.js';
import type { Session } from '@robota-sdk/agent-session';

function resolveForkAgentDefinition(
  agentType: string,
  options: IForkExecutionOptions,
  parentSession: Session,
): IAgentDefinition {
  const deps = retrieveAgentToolDeps(parentSession);
  // An injected built-in set replaces the module built-ins here too.
  const definition =
    deps?.customAgentRegistry?.(agentType) ??
    (deps?.builtInAgents
      ? deps.builtInAgents.find((agent) => agent.name === agentType)
      : getBuiltInAgent(agentType));
  if (!definition) {
    throw new Error(`Unknown agent type: ${agentType}`);
  }
  const effort = options.effort ?? definition.effort ?? parentSession.getModelEffort();
  return {
    ...definition,
    ...(options.model ? { model: options.model } : {}),
    ...(options.allowedTools ? { tools: options.allowedTools } : {}),
    ...(effort !== 'auto' ? { effort } : {}),
  };
}

export async function runSkillInFork(
  content: string,
  options: IForkExecutionOptions,
  parentSession: Session,
): Promise<string> {
  options.signal?.throwIfAborted();
  const deps = retrieveAgentToolDeps(parentSession);
  if (!deps) {
    throw new ForkExecutionUnavailableError();
  }
  const agentType = options.agent ?? 'general-purpose';
  const agentDefinition = resolveForkAgentDefinition(agentType, options, parentSession);
  const forkSession = createSubagentSession({
    host: deps.host,
    pathProtection: deps.pathProtection,
    agentDefinition,
    // The rules the parent's gate enforces now (presets included), not the settings file.
    parentConfig: parentConfigWithEffectiveRules(deps),
    ...(deps.modelAliases !== undefined ? { modelAliases: deps.modelAliases } : {}),
    parentContext: deps.context,
    parentTools: deps.tools,
    provider: deps.provider,
    terminal: deps.terminal,
    // A fork continues the SAME conversation in the same place, so it inherits the parent
    // session's root rather than re-deriving one.
    cwd: parentSession.getCwd(),
    isForkWorker: true,
    // The mode the parent is in now: a fork started after a switch to `plan` must not edit.
    permissionMode: parentSession.getPermissionMode(),
    ...(deps.commandSemanticRoles ? { commandSemanticRoles: deps.commandSemanticRoles } : {}),
    ...(deps.modelCommandToolPrefix ? { modelCommandToolPrefix: deps.modelCommandToolPrefix } : {}),
    permissionHandler: deps.permissionHandler,
    ...subagentCommandSandbox(deps.sandboxClient),
    hooks: deps.hooks,
    hookTypeExecutors: deps.hookTypeExecutors,
    trackBackgroundHook: deps.trackBackgroundHook,
    onTextDelta: deps.onTextDelta,
    onToolExecution: deps.onToolExecution,
  });
  return options.signal
    ? forkSession.run(content, undefined, { signal: options.signal })
    : forkSession.run(content);
}
