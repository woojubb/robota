/**
 * The TUI's session-option mapping, split out of `TuiInteractionChannel`.
 *
 * Pure: it maps the channel's already-resolved options onto the framework's `TInteractiveSessionOptions`.
 * The channel then builds through the shared `buildRuntimeSession` seam (agent-framework),
 * never a private `new InteractiveSession`: one session-construction SSOT across the TUI, print, and
 * `--serve`.
 */

import type { ITuiInteractionChannelOptions } from './tui-channel-options.js';
import type { TInteractiveSessionOptions } from '@robota-sdk/agent-framework';

/** Map the channel's resolved options onto the framework session-construction options. */
export function buildTuiSessionOptions(
  opts: ITuiInteractionChannelOptions,
): TInteractiveSessionOptions {
  return {
    host: opts.host,
    cwd: opts.cwd,
    ...(opts.livePromptTrace ? { livePromptTrace: opts.livePromptTrace } : {}),
    provider: opts.provider,
    ...(opts.executionJournals !== undefined ? { executionJournals: opts.executionJournals } : {}),
    ...(opts.helperProvider !== undefined ? { helperProvider: opts.helperProvider } : {}),
    ...(opts.providerOwnership !== undefined ? { providerOwnership: opts.providerOwnership } : {}),
    ...(opts.providerErrorGuidance !== undefined
      ? { providerErrorGuidance: opts.providerErrorGuidance }
      : {}),
    ...(opts.promptFileReferenceTag !== undefined
      ? { promptFileReferenceTag: opts.promptFileReferenceTag }
      : {}),
    ...(opts.modelCommandToolPrefix !== undefined
      ? { modelCommandToolPrefix: opts.modelCommandToolPrefix }
      : {}),
    ...(opts.subagentHookEnvironmentNames !== undefined
      ? { subagentHookEnvironmentNames: opts.subagentHookEnvironmentNames }
      : {}),
    ...(opts.observerFailureWarningCode !== undefined
      ? { observerFailureWarningCode: opts.observerFailureWarningCode }
      : {}),
    ...(opts.commandHookShell !== undefined ? { commandHookShell: opts.commandHookShell } : {}),
    ...(opts.bare === true ? { bare: true } : {}),
    ...(opts.skipConfiguredHooks === true ? { skipConfiguredHooks: true } : {}),
    ...(opts.orgPolicy !== undefined ? { orgPolicy: opts.orgPolicy } : {}),
    ...(opts.projectAccess !== undefined ? { projectAccess: opts.projectAccess } : {}),
    ...(opts.projectSettingsPaths !== undefined
      ? { projectSettingsPaths: opts.projectSettingsPaths }
      : {}),
    ...(opts.baselinePermissionAllow !== undefined
      ? { baselinePermissionAllow: opts.baselinePermissionAllow }
      : {}),
    ...(opts.taskContext !== undefined ? { taskContext: opts.taskContext } : {}),
    ...(opts.contributionSources !== undefined
      ? { contributionSources: opts.contributionSources }
      : {}),
    ...(opts.skillRoots !== undefined ? { skillRoots: opts.skillRoots } : {}),
    ...(opts.userSettingsSources !== undefined
      ? { userSettingsSources: opts.userSettingsSources }
      : {}),
    ...(opts.environment !== undefined ? { environment: opts.environment } : {}),
    ...(opts.resolveProviderCredential !== undefined
      ? { resolveProviderCredential: opts.resolveProviderCredential }
      : {}),
    ...(opts.editCheckpointStore !== undefined
      ? { editCheckpointStore: opts.editCheckpointStore }
      : {}),
    ...(opts.externalEventVerifierFactory !== undefined
      ? { externalEventVerifierFactory: opts.externalEventVerifierFactory }
      : {}),
    ...(opts.externalEventGrantHistory !== undefined
      ? { externalEventGrantHistory: opts.externalEventGrantHistory }
      : {}),
    // Forward the resolved model so `--model` takes effect rather than falling through to the
    // session's config/default model.
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(opts.effort !== undefined ? { effort: opts.effort } : {}),
    ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
    ...(opts.maxOutputTokens !== undefined ? { maxOutputTokens: opts.maxOutputTokens } : {}),
    ...(opts.presetSystemPrompt !== undefined
      ? { presetSystemPrompt: opts.presetSystemPrompt }
      : {}),
    ...(opts.productSections !== undefined ? { productSections: opts.productSections } : {}),
    ...(opts.responseFormat !== undefined ? { responseFormat: opts.responseFormat } : {}),
    ...(opts.outputStyle !== undefined ? { outputStyle: opts.outputStyle } : {}),
    permissionMode: opts.permissionMode,
    maxTurns: opts.maxTurns,
    // No injected permission/ask handlers — the TUI subscribes to the session's
    // transport-neutral `permission_request`/`ask_request` events (wireSessionEvents) and answers via
    // `resolvePermission`/`resolveAsk`. The local Ink queues + rendering are unchanged.
    sessionStore: opts.sessionStore,
    disableSessionLoops: opts.disableSessionLoops,
    resolveDefaultLoopPrompt: opts.resolveDefaultLoopPrompt,
    resumeSessionId: opts.resumeSessionId,
    ...(opts.acceptedDigest !== undefined ? { acceptedDigest: opts.acceptedDigest } : {}),
    forkSession: opts.forkSession,
    ...(opts.workspaceMovedFrom !== undefined
      ? { workspaceMovedFrom: opts.workspaceMovedFrom }
      : {}),
    sessionName: opts.sessionName,
    // The session names itself after its first real turn, unless it already has a name.
    autoName: true,
    backgroundTaskRunners: opts.backgroundTaskRunners,
    ...(opts.toolCallHandoff !== undefined ? { toolCallHandoff: opts.toolCallHandoff } : {}),
    subagentRunnerFactory: opts.subagentRunnerFactory,
    ...(opts.agentDefinitions !== undefined ? { agentDefinitions: opts.agentDefinitions } : {}),
    ...(opts.agentDefinitionRoots !== undefined
      ? { agentDefinitionRoots: opts.agentDefinitionRoots }
      : {}),
    ...(opts.pluginDirectories !== undefined ? { pluginDirectories: opts.pluginDirectories } : {}),
    ...(opts.additionalTools !== undefined ? { additionalTools: opts.additionalTools } : {}),
    ...(opts.defaultTools !== undefined ? { defaultTools: opts.defaultTools } : {}),
    ...(opts.toolExecutionPolicy !== undefined
      ? { toolExecutionPolicy: opts.toolExecutionPolicy }
      : {}),
    ...(opts.sandboxClient !== undefined ? { sandboxClient: opts.sandboxClient } : {}),
    commandModules: opts.commandModules,
    commandHostAdapters: opts.commandHostAdapters,
    shellExec: opts.shellExec,
    ...(opts.remoteCommandPolicy ? { remoteCommandPolicy: opts.remoteCommandPolicy } : {}),
    language: opts.language,
    agentName: opts.agentName,
    activePresetId: opts.activePresetId,
    persona: opts.persona,
    systemPrompt: opts.systemPrompt,
    appendSystemPrompt: opts.appendSystemPrompt,
    allowedTools: opts.allowedTools,
    deniedTools: opts.deniedTools,
    enableParallelSubagents: opts.enableParallelSubagents,
    selfVerification: opts.selfVerification,
    terminalHandoff: opts.terminalHandoff,
    // The session reads these when `/provider switch` hot-swaps. Absent, the switch throws
    // "Unknown provider: <name>. Currently supported: " with an EMPTY list — measured, not inferred.
    ...(opts.providerDefinitions ? { providerDefinitions: opts.providerDefinitions } : {}),
    // Forward the surface-resolved memory fields only when present (absent ⇒ OFF).
    ...(opts.memoryStore ? { memoryStore: opts.memoryStore } : {}),
    ...(opts.automaticMemory ? { automaticMemory: opts.automaticMemory } : {}),
    ...(opts.recallMemory ? { recallMemory: opts.recallMemory } : {}),
    // The owner-prompt append (absent ⇒ the controller records nothing).
    ...(opts.promptHistory ? { promptHistory: opts.promptHistory } : {}),
  };
}
