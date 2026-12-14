import { FileSessionLogger, SilentSessionLogger } from '@robota-sdk/agent-session';

import { NOOP_TERMINAL } from './interactive-session-execution.js';
import { createProjectPermissionPersistence } from './project-permission-persistence.js';

import type { IInitOptions } from './interactive-session-options.js';
import type { ICreateSessionOptions } from '../assembly/index.js';

function getCommandSemanticRoles(
  options: IInitOptions,
): ICreateSessionOptions['commandSemanticRoles'] {
  if (options.commandSemanticRoles) return options.commandSemanticRoles;
  return (options.commandModules?.flatMap((module) => module.systemCommands ?? []) ?? []).reduce(
    (roles, command) =>
      command.semanticRole ? { ...roles, [command.semanticRole]: command.name } : roles,
    {} as NonNullable<ICreateSessionOptions['commandSemanticRoles']>,
  );
}

/**
 * The single place `IInitOptions` becomes `ICreateSessionOptions`.
 *
 * The product declares `buildRuntimeSession` its one session-construction seam, but the
 * OPTION surface reaching it was mapped by hand inside the initializer, mixed in with config merging
 * and path resolution. A projection that is not separately addressable is one nothing can check, and
 * that is how `guardrails` and `effort` came to be declared, consumed, and never
 * set. `scan-option-reachability` measures this function's output against the declared surface.
 *
 * Nothing is decided here: every value is either passed through or read from `deps`.
 */
export interface ICreateSessionProjectionDeps {
  mergedConfig: ICreateSessionOptions['config'];
  cwd: ICreateSessionOptions['cwd'];
  context: ICreateSessionOptions['context'];
  projectInfo: ICreateSessionOptions['projectInfo'];
  sessionId: ICreateSessionOptions['sessionId'];
  contextCapacityHint: ICreateSessionOptions['contextCapacityHint'];
  contributionSources: ICreateSessionOptions['contributionSources'];
  skillRoots: ICreateSessionOptions['skillRoots'];
}

export function buildCreateSessionOptions(
  options: IInitOptions,
  deps: ICreateSessionProjectionDeps,
): ICreateSessionOptions {
  const {
    mergedConfig,
    cwd,
    context,
    projectInfo,
    sessionId,
    contextCapacityHint,
    contributionSources,
    skillRoots,
  } = deps;
  const persistProjectPermission = createProjectPermissionPersistence(
    options.projectAccess,
    options.projectSettingsPaths,
    options.host,
  );
  return {
    host: options.host,
    config: mergedConfig,
    cwd,
    context,
    contributionSources,
    skillRoots,
    ...(options.pluginSkills !== undefined ? { pluginSkills: options.pluginSkills } : {}),
    projectInfo,
    permissionMode: options.permissionMode,
    baselinePermissionAllow: options.baselinePermissionAllow,
    maxTurns: options.maxTurns,
    ...(options.toolExecutionPolicy !== undefined
      ? { toolExecutionPolicy: options.toolExecutionPolicy }
      : {}),
    terminal: NOOP_TERMINAL,
    sessionLogger:
      options.sessionLogSink === undefined
        ? new SilentSessionLogger()
        : new FileSessionLogger(options.sessionLogSink, {
            // The host says how its process ends; without it a log loses the buffered tail of an
            // abnormal exit and nothing else.
            registerExitFlush: options.host.registerExitFlush,
          }),
    ...(options.transcriptPath !== undefined ? { transcriptPath: options.transcriptPath } : {}),
    permissionHandler: options.permissionHandler,
    ...(persistProjectPermission === undefined ? {} : { persistProjectPermission }),
    // The channel's unified ask renderer doubles as the model-question seam for tools.
    ...(options.askHandler ? { ask: options.askHandler } : {}),
    provider: options.provider,
    ...(options.helperProvider !== undefined ? { helperProvider: options.helperProvider } : {}),
    ...(options.journalSource !== undefined ? { journalSource: options.journalSource } : {}),
    ...(options.providerOwnership !== undefined
      ? { providerOwnership: options.providerOwnership }
      : {}),
    onTextDelta: options.onTextDelta,
    ...(options.onThinkingDelta !== undefined ? { onThinkingDelta: options.onThinkingDelta } : {}),
    onContextUpdate: options.onContextUpdate,
    onCompactEvent: options.onCompactEvent,
    onToolExecution: options.onToolExecution,
    ...(options.onProviderCall !== undefined ? { onProviderCall: options.onProviderCall } : {}),
    checkpointHistory: options.checkpointHistory,
    sessionId,
    allowedTools: options.allowedTools,
    deniedTools: options.deniedTools,
    disableBuiltInHookExecutors: options.disableBuiltInHookExecutors,
    commandHookShell: options.commandHookShell,
    model: options.model,
    ...(options.effort !== undefined ? { effort: options.effort } : {}),
    ...(options.presetSystemPrompt !== undefined
      ? { presetSystemPrompt: options.presetSystemPrompt }
      : {}),
    ...(options.productSections !== undefined ? { productSections: options.productSections } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.maxOutputTokens !== undefined ? { maxOutputTokens: options.maxOutputTokens } : {}),
    ...(options.contextMaxTokens !== undefined
      ? { contextMaxTokens: options.contextMaxTokens }
      : {}),
    appendSystemPrompt: options.appendSystemPrompt,
    ...(options.outputStyle !== undefined ? { outputStyle: options.outputStyle } : {}),
    ...(options.persona !== undefined ? { persona: options.persona } : {}),
    ...(options.systemPrompt ? { systemPromptBuilder: () => options.systemPrompt! } : {}),
    // The consumer-supplied guardrail registry, and the one place it could be lost.
    //
    // The CONSUMING end already worked: `create-session.ts` installs a `PreToolUse` guardrail hook
    // whenever the registry is non-empty. It could not be SET, because this projection dropped it —
    // so the documented capability was UNREACHABLE from every public surface rather
    // than merely unused. The repo ships no implementation of it; it is an extension port, which is
    // precisely why a broken chain removed the capability instead of leaving it idle.
    //
    // A correction to this item's own analysis, recorded because a plan built on a wrong map is worse
    // than no plan: the task states that `ICreateSessionOptions.guardrails` (a name → function map)
    // and the config schema's `guardrails` (a string array) "cannot satisfy each other, no code
    // bridges them". They are not rivals. The config array sits on a guardrail HOOK definition and
    // selects WHICH registered guardrails run; this option is the registry that supplies them; and
    // `resolveGuardrailHooks` at `create-session.ts` is the bridge, which has existed all along.
    // Nothing needed reconciling — the registry simply had no way in.
    //
    // Conditional spreads for consistency with the ~15 optional keys around them, NOT because the
    // spread hazard applies: review measured that it cannot fire here.
    // `exactOptionalPropertyTypes` is set nowhere in this repo, the consumer branches on truthiness,
    // and this object is passed straight into `createSession` rather than spread over a base. An
    // earlier revision of this comment cited that hazard as the reason — the right shape justified by
    // a mechanism that does not reach it, which is a claim to correct rather than keep.
    ...(options.guardrails !== undefined ? { guardrails: options.guardrails } : {}),
    backgroundTaskRunners: options.backgroundTaskRunners,
    ...(options.toolCallHandoff !== undefined ? { toolCallHandoff: options.toolCallHandoff } : {}),
    subagentRunnerFactory: options.subagentRunnerFactory,
    ...(options.modelAliases !== undefined ? { modelAliases: options.modelAliases } : {}),
    // The fork job's record store reaches the runner through the agent runtime.
    ...(options.resumeSessionStore !== undefined
      ? { resumeSessionStore: options.resumeSessionStore }
      : {}),
    // Composition-root-contributed subagent definitions (capability packs).
    ...(options.agentDefinitions ? { agentDefinitions: options.agentDefinitions } : {}),
    ...(options.agentDefinitionRoots !== undefined
      ? { agentDefinitionRoots: options.agentDefinitionRoots }
      : {}),
    ...(options.commandModules?.some((module) =>
      module.sessionRequirements?.includes('runtime'),
    )
      ? { enableAgentRuntime: true }
      : {}),
    ...(options.enableParallelSubagents !== undefined
      ? { enableParallelSubagents: options.enableParallelSubagents }
      : {}),
    ...(options.selfVerification !== undefined
      ? { selfVerification: options.selfVerification }
      : {}),
    ...(options.commandModules || options.commandDescriptors
      ? {
          commandDescriptors: [
            ...(options.commandDescriptors ?? []),
            ...(options.commandModules?.flatMap((module) => module.commandDescriptors ?? []) ?? []),
          ],
        }
      : {}),
    commandSemanticRoles: getCommandSemanticRoles(options),
    modelCommandExecutor: options.modelCommandExecutor,
    modelCommandToolPrefix: options.modelCommandToolPrefix,
    subagentHookEnvironmentNames: options.subagentHookEnvironmentNames,
    observerFailureWarningCode: options.observerFailureWarningCode,
    isModelCommandInvocable: options.isModelCommandInvocable,
    editCheckpointRecorder: options.editCheckpointRecorder,
    reversibleExecution: options.reversibleExecution,
    sandboxClient: options.sandboxClient,
    ...(options.disableAutoMode === true ? { disableAutoMode: true } : {}),
    // Projected beside the client, never derived from it — a client's class name is not a
    // registry key, and guessing one is how a child ends up looking sandboxed while sharing nothing.
    sandboxType: options.sandboxType,
    agentName: options.agentName,
    ...(options.activePresetId !== undefined ? { activePresetId: options.activePresetId } : {}),
    ...(options.additionalTools ? { additionalTools: options.additionalTools } : {}),
    ...(options.defaultTools ? { defaultTools: options.defaultTools } : {}),
    // Every interactive session exposes the goal completion-signal tool so /goal and
    // --goal can drive autonomous pursuit. It is inert unless a goal is active.
    includeGoalTool: true,
    includeSessionLoopDecisionTool: true,
    ...(options.peerReply ? { peerReply: options.peerReply } : {}),
    ...(options.peerSendFile ? { peerSendFile: options.peerSendFile } : {}),
    ...(options.responseFormat ? { responseFormat: options.responseFormat } : {}),
    ...(contextCapacityHint !== undefined ? { contextCapacityHint } : {}),
  };
}
