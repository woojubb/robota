import {
  ConversationAgent,
  executionCapabilities,
  requireCapability,
} from '@robota-sdk/agent-core';

import { CompactionOrchestrator } from './compaction-orchestrator.js';
import { ContextWindowTracker } from './context-window-tracker.js';
import { PermissionEnforcer } from './permission-enforcer.js';

import type { TTrackBackgroundHook } from './background-hooks.js';
import type { ISessionOptions } from './session-types.js';
import type {
  TAgentExecutionConfig,
  TExecutionProvider,
  IEventService,
  IToolWithEventService,
  TPermissionMode,
  TSideCall,
} from '@robota-sdk/agent-core';

export function buildPermissionEnforcer(
  options: ISessionOptions,
  sessionId: string,
  cwd: string,
  getPermissionMode: () => TPermissionMode,
  transcriptPath: string | undefined,
  sideCall: TSideCall,
  trackBackground?: TTrackBackgroundHook,
): PermissionEnforcer {
  return new PermissionEnforcer({
    pathProtection: options.pathProtection,
    sessionId,
    cwd,
    getPermissionMode,
    config: {
      permissions: options.permissions ?? { allow: [], deny: [] },
      hooks: options.hooks,
    },
    // Top level, beside `config` and not inside it — the constructor reads
    // `options.presetFreePermissions`. Nested, it was silently `undefined` on the only wiring that
    // matters, so the enforcer fell back to `config.permissions` (startup preset already baked in)
    // and reproduced the exact bug this change fixes. Excess-property checking does not catch this:
    // the conditional-spread idiom suppresses it.
    ...(options.presetFreePermissions !== undefined
      ? { presetFreePermissions: options.presetFreePermissions }
      : {}),
    terminal: options.terminal,
    permissionHandler: options.permissionHandler,
    ...(options.commandSandbox !== undefined ? { commandSandbox: options.commandSandbox } : {}),
    ...(options.permissionClassifier !== undefined
      ? { permissionClassifier: options.permissionClassifier, sideCall }
      : {}),
    promptForApprovalFn: options.promptForApproval,
    sessionLogger: options.sessionLogger,
    onToolExecution: options.onToolExecution,
    hookTypeExecutors: options.hookTypeExecutors,
    trackBackground,
    ...(options.homeDirectory !== undefined ? { homeDirectory: options.homeDirectory } : {}),
    ...(options.resolveInWorkspace !== undefined
      ? { resolveInWorkspace: options.resolveInWorkspace }
      : {}),
    ...(options.canonicalizePath !== undefined
      ? { canonicalizePath: options.canonicalizePath }
      : {}),
    transcriptPath,
    onProjectAllowTool: options.onProjectAllowTool,
    // Forward the background/subagent task permission policy + its own allow/deny lists.
    permissionPolicy: options.permissionPolicy,
    taskPermissions: options.taskPermissions,
  });
}

/**
 * The trackers a session keeps. Compaction is a capability: a provider without it gets a tracker
 * whose trigger is off, and a numeric threshold written for such a provider is refused rather than
 * left to trip a refusal on every later turn.
 */
export function buildSessionTrackers(
  options: ISessionOptions,
  provider: TExecutionProvider,
  model: string,
  readContextWindow: () => number | undefined,
  sessionId: string,
  cwd: string,
  sideCall: TSideCall,
): { contextTracker: ContextWindowTracker; compactionOrchestrator: CompactionOrchestrator } {
  const compacts = executionCapabilities(provider).compaction;
  if (typeof options.autoCompactThreshold === 'number')
    requireCapability(provider, 'compaction', 'an automatic compaction threshold');
  const contextTracker = new ContextWindowTracker(
    readContextWindow,
    compacts ? options.autoCompactThreshold : false,
  );
  const compactionOrchestrator = new CompactionOrchestrator({
    sessionId,
    cwd,
    model,
    hooks: options.hooks,
    compactInstructions: options.compactInstructions,
    basePrompt: options.compactionBasePrompt,
    hookTypeExecutors: options.hookTypeExecutors,
    sideCall,
  });
  return { contextTracker, compactionOrchestrator };
}

export function buildConversationAgent(
  options: ISessionOptions,
  permissionEnforcer: PermissionEnforcer,
  tools: IToolWithEventService[],
  provider: TExecutionProvider,
  model: string,
  systemMessage: string,
  eventService: IEventService,
): ConversationAgent {
  const wrappedTools = permissionEnforcer.wrapTools(tools);
  const agentConfig: TAgentExecutionConfig = {
    name: options.agentName ?? 'agent',
    aiProviders: [provider],
    ...(options.providerOwnership !== undefined
      ? { providerOwnership: { [provider.name]: options.providerOwnership } }
      : {}),
    defaultModel: {
      provider: provider.name,
      model,
      ...(options.effort !== undefined && { effort: options.effort }),
      // The same two channels `applyModelOptions` writes on a live session, so the
      // startup answer and the mid-session answer are the same answer.
      ...(options.temperature !== undefined && { temperature: options.temperature }),
      ...(options.maxOutputTokens !== undefined && { maxTokens: options.maxOutputTokens }),
    },
    // Single source of truth for the system prompt (agent-level, not model config).
    systemMessage,
    tools: wrappedTools,
    ...(options.toolExecutionPolicy !== undefined
      ? { toolExecutionPolicy: options.toolExecutionPolicy }
      : {}),
    // A tool denied outright by name is withheld from the model, not offered and refused.
    isToolVisible: (toolName) => permissionEnforcer.isToolVisible(toolName),
    logging: { enabled: false },
    // The session-owned observable event bus. Tools (incl. the FunctionTool span
    // emit) are wired to it via the agent, so the interactive turn can subscribe to span-completion
    // events and project them onto session history. Absent this, the agent falls back to the no-op
    // default event service and no span events fire.
    eventService,
    ...(options.providerTimeout !== undefined && { timeout: options.providerTimeout }),
    ...(options.responseFormat ? { responseFormat: options.responseFormat } : {}),
    // The "ask the user" port rides the agent config into tool execution contexts.
    ...(options.ask ? { ask: options.ask } : {}),
    // Surface-injected remediation wording for the core's hard-capacity notice.
    ...(options.contextCapacityHint !== undefined
      ? { contextCapacityHint: options.contextCapacityHint }
      : {}),
    // The same host budget the session's own tracker reads, so core plans against one number.
    ...(options.contextMaxTokens !== undefined
      ? { contextMaxTokens: options.contextMaxTokens }
      : {}),
  };
  return new ConversationAgent(agentConfig);
}
