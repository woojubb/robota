import type { ISessionConversationSnapshot } from '@robota-sdk/agent-interface/session';
import type { IToolAppView, TUniversalMessagePart } from '@robota-sdk/agent-core';
/**
 * Session initialization helpers for InteractiveSession.
 *
 * Handles async config/context loading, plugin merging, and session creation.
 * Option interfaces live in interactive-session-options.ts.
 * Session restore logic lives in interactive-session-restore.ts.
 */

import { createLogger, executionCapabilities } from '@robota-sdk/agent-core';

import { buildCreateSessionOptions } from './create-session-projection.js';
import { applyForkedSystemPrompt } from './interactive-session-fork-record.js';
import {
  applyInteractiveWorkspaceManifest,
  interactivePresetOptions,
  interactiveSandboxOptions,
  restoreInteractiveSandboxSnapshot,
} from './interactive-session-init-workspace.js';
import {
  loadInteractiveProjectConfig,
  loadInteractiveProjectContext,
} from './interactive-session-project-context.js';
import { injectSavedMessage } from './interactive-session-restore.js';
import { deriveContextCapacityHint } from '../assembly/context-capacity-hint.js';
import { createSession } from '../assembly/index.js';
import { loadHostBundlePluginsFromScopes } from '../plugins/index.js';
import {
  requireSessionPluginFiles,
  sessionPluginDirectories,
  sessionPluginSettingsPath,
} from './session-plugin-skills.js';
import {
  mergePluginHooksWithSources,
  mergeHooksIntoConfig,
} from '../plugins/plugin-hooks-merger.js';

import type { ICommand } from '../command-api/types.js';
import type { ISessionJournalSource } from '../assembly/create-session-types.js';
import type {
  IInteractiveSessionStandardOptions,
  IInitOptions,
} from './interactive-session-options.js';
import type { ICapabilityDescriptor } from '../capabilities/types.js';
import type { IEditCheckpointStore } from '../checkpoints/edit-checkpoint-types.js';
import type { ICommandResult } from '../commands/index.js';
import type { IResolvedConfig } from '../config/config-types.js';
import type { IContextFileEntry } from '../context/context-loader.js';
import type { IComposedSystemPrompt } from '../context/system-prompt-types.js';
import type {
  IContextWindowState,
  TProviderCallObservation,
  TToolArgs,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import type { ICompactEvent, ISystemPromptManifest } from '@robota-sdk/agent-interface/session';
import type { Session } from '@robota-sdk/agent-session';

const logger = createLogger('InteractiveSessionInit');

export type {
  IInteractiveSessionStandardOptions,
  IInteractiveSessionInjectedOptions,
  TInteractiveSessionOptions,
  IInitOptions,
} from './interactive-session-options.js';
export { injectSavedMessage, loadSessionRecord } from './interactive-session-restore.js';

/** Return value of createInteractiveSession — session plus staleness tracking data. */
export interface ICreatedInteractiveSession {
  session: Session;
  /** Per-file entries for AGENTS.md files loaded at startup. Used for staleness detection. */
  agentsFileEntries: IContextFileEntry[];
  /** Per-file entries for CLAUDE.md files loaded at startup. Used for staleness detection. */
  projectNotesFileEntries: IContextFileEntry[];
  /**
   * Rebuilds the system message given updated agentsMd and projectNotesMd strings. An
   * optional `overrides.persona` re-applies a preset persona to the live prompt; an
   * optional `overrides.selfVerification` toggles the verify-before-done section. Either override
   * is retained for subsequent (override-less) rebuilds.
   */
  rebuildSystemMessage: (
    agentsMd: string,
    projectNotesMd: string,
    overrides?: { persona?: string; selfVerification?: boolean | string },
  ) => IComposedSystemPrompt;
}

/**
 * Create and return a fully initialized Session.
 *
 * Loads config, context, project info in parallel, merges plugin hooks,
 * then constructs the session via createSession().
 */
export async function createInteractiveSession(
  options: IInitOptions,
): Promise<ICreatedInteractiveSession> {
  const cwd = options.cwd;
  const { config, context, projectInfo, contributionSources, hookSources } =
    await loadInteractiveProjectContext(options);
  options.resumeAdmissionSignal?.throwIfAborted();

  let mergedConfig: IResolvedConfig = options.language
    ? { ...config, language: options.language }
    : config;
  if (options.skipConfiguredHooks === true) mergedConfig = { ...mergedConfig, hooks: undefined };
  const effectiveHookSources = options.skipConfiguredHooks === true ? [] : [...hookSources];

  // A restricted session still sees user-installed plugins; see `sessionPluginDirectories`.
  const pluginFiles = options.host.files?.sync;
  const pluginsDirs = sessionPluginDirectories({ ...options, fs: pluginFiles });
  // Built through the composition root so a disabled plugin's hooks do not
  // load. The bare constructor defaults the enablement map to `{}`, which reads as "nothing
  // disabled" — indistinguishable from a user who disabled nothing. `pluginsDirs` stays a local
  // because the failure log below names it.
  const pluginSettingsPath = sessionPluginSettingsPath(options);
  if (pluginSettingsPath !== undefined && pluginsDirs.length > 0) {
    const fs = requireSessionPluginFiles(pluginFiles);
    try {
      const plugins = loadHostBundlePluginsFromScopes(pluginsDirs, {
        settingsPath: pluginSettingsPath,
        fs,
      });
      if (plugins.length > 0) {
        const pluginHooks = mergePluginHooksWithSources(plugins);
        mergedConfig = {
          ...mergedConfig,
          hooks: mergeHooksIntoConfig(
            mergedConfig.hooks as Record<string, Array<Record<string, unknown>>> | undefined,
            pluginHooks.hooks as Record<string, Array<Record<string, unknown>>>,
          ),
        };
        effectiveHookSources.push(...pluginHooks.hookSources);
      }
    } catch (error) {
      // allow-fallback: a plugin problem must not stop the session from starting; what it
      // must not do is stay invisible — a normal case (no plugins dir) and an error (load failed)
      // must not produce the same silence, or a user whose hooks stopped running has nothing to
      // look at. The loader reports and skips per plugin, so reaching here at all means discovery
      // itself failed.
      logger.warn('plugin discovery failed — no bundle plugin hooks are active this session', {
        pluginsDirs,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const sandboxRestored = await restoreInteractiveSandboxSnapshot(options);
  options.resumeAdmissionSignal?.throwIfAborted();
  if (!sandboxRestored) {
    await applyInteractiveWorkspaceManifest(options, cwd);
  }
  options.resumeAdmissionSignal?.throwIfAborted();

  const sessionId =
    options.resumeSessionId && !options.forkSession ? options.resumeSessionId : undefined;

  // The core hard-capacity notice is product-neutral; derive an actionable remediation
  // hint from THIS surface's registered command set (e.g. a `/compact` command) so the notice
  // regains a concrete next step without baking product vocabulary into the neutral core.
  const contextCapacityHint = deriveContextCapacityHint(
    options.commandSemanticRoles?.contextReduction,
  );

  const { session, rebuildSystemMessage } = await createSession(
    buildCreateSessionOptions(options, {
      mergedConfig,
      cwd,
      context,
      projectInfo,
      sessionId,
      contextCapacityHint,
      contributionSources,
      skillRoots: options.skillRoots,
    }),
    effectiveHookSources,
  );

  return {
    session,
    agentsFileEntries: context.agentsFileEntries ?? [],
    projectNotesFileEntries: context.projectNotesFileEntries ?? [],
    rebuildSystemMessage,
  };
}

/** Dependencies injected into initializeInteractiveSessionAsync from the class. */
export interface IAsyncInitDeps {
  /** Currently stored sandbox snapshot ID (may be set by restore). */
  sandboxSnapshotId: string | undefined;
  /** Session ID to resume (may be set by restore). */
  resumeSessionId: string | undefined;
  /** Messages deferred until the session is created (set during restore). */
  pendingRestoreMessages: TUniversalMessage[] | null;
  pendingRestoreConversation?: ISessionConversationSnapshot | null;
  /** The scope of a complete conversation read under its own durable writer claim. */
  pendingManagedRestoreOwner?: Pick<ISessionConversationSnapshot, 'id' | 'cwd'>;
  /** The durable journals the Session holds and the proof this process may write them. */
  journalSource?: ISessionJournalSource;
  /** The resumed record's assembled prompt — see {@link applyForkedSystemPrompt}. */
  restoredSystemPrompt: string | undefined;
  /** The sections `restoredSystemPrompt` was composed from, when the record carried them. */
  restoredSystemPromptManifest: ISystemPromptManifest | undefined;
  /** Registry-backed internal prompt handlers; never public InteractiveSession options. */
  permissionHandler: IInitOptions['permissionHandler'];
  askHandler: IInitOptions['askHandler'];
  /** Callbacks for handling events during initialization. */
  onTextDelta: (delta: string) => void;
  onThinkingDelta?: (delta: string) => void;
  onContextUpdate: (state: IContextWindowState) => void;
  onCompactEvent: (event: ICompactEvent) => void;
  onToolExecution: (event: {
    type: 'start' | 'end';
    toolName: string;
    toolArgs?: TToolArgs;
    success?: boolean;
    denied?: boolean;
    toolResultData?: string;
    toolResultParts?: TUniversalMessagePart[];
    /** The source's view of the result, for a surface that can host one; never model context. */
    view?: IToolAppView;
  }) => void;
  onProviderCall: (observation: TProviderCallObservation) => void;
  checkpointHistory: () => void;
  executeModelCommand: (command: string, args: string) => Promise<ICommandResult | null>;
  isModelCommandInvocable: (command: string) => boolean;
  commandDescriptors: readonly ICapabilityDescriptor[];
  commandSemanticRoles: IInitOptions['commandSemanticRoles'];
  /** The plugin skills the session loaded, so the prompt names the ones the router runs. */
  pluginSkills: readonly ICommand[];
  setEditCheckpointStore: (store: IEditCheckpointStore) => void;
  /** The session's answer route to a peer (`peer_reply`). */
  peerReply?: IInitOptions['peerReply'];
  /** How the model sends a file to another session (`peer_send_file`). */
  peerSendFile?: IInitOptions['peerSendFile'];
}

/** Result returned from initializeInteractiveSessionAsync. */
export interface IAsyncInitResult {
  session: Session;
  agentsFileEntries: IContextFileEntry[];
  projectNotesFileEntries: IContextFileEntry[];
  rebuildSystemMessage: ICreatedInteractiveSession['rebuildSystemMessage'];
  autoCompactThresholdSource: 'default' | 'settings';
}

/**
 * Async initialization flow extracted from InteractiveSession.initializeAsync.
 *
 * Loads config, creates the session, injects pending restore messages, and
 * returns the initialized session plus metadata. The caller is responsible
 * for wiring the result back into the class (bgTracker.subscribe, persist, etc.).
 */
export async function initializeInteractiveSessionAsync(
  options: IInteractiveSessionStandardOptions,
  deps: IAsyncInitDeps,
): Promise<IAsyncInitResult> {
  const loadedConfig = await loadInteractiveProjectConfig(
    options.config,
    options.projectAccess,
    options.projectSettingsPaths,
    options.userSettingsSources,
    options.environment,
  );
  options.resumeAdmissionSignal?.throwIfAborted();
  const { config, hookSources } = loadedConfig;
  const autoCompactThresholdSource =
    config.autoCompactThreshold === undefined ? 'default' : 'settings';
  const checkpointStore = options.editCheckpointStore;
  if (checkpointStore !== undefined) deps.setEditCheckpointStore(checkpointStore);

  const created = await createInteractiveSession({
    host: options.host,
    cwd: options.cwd,
    provider: options.provider,
    ...(options.helperProvider !== undefined ? { helperProvider: options.helperProvider } : {}),
    ...(deps.journalSource !== undefined ? { journalSource: deps.journalSource } : {}),
    ...(options.providerOwnership !== undefined
      ? { providerOwnership: options.providerOwnership }
      : {}),
    ...(options.resumeAdmissionSignal !== undefined
      ? { resumeAdmissionSignal: options.resumeAdmissionSignal }
      : {}),
    ...(options.projectAccess !== undefined ? { projectAccess: options.projectAccess } : {}),
    ...(options.projectSettingsPaths !== undefined
      ? { projectSettingsPaths: options.projectSettingsPaths }
      : {}),
    ...(options.taskContext !== undefined ? { taskContext: options.taskContext } : {}),
    ...(options.userSettingsSources !== undefined
      ? { userSettingsSources: options.userSettingsSources }
      : {}),
    ...(options.environment !== undefined ? { environment: options.environment } : {}),
    ...(options.resolveProviderCredential !== undefined
      ? { resolveProviderCredential: options.resolveProviderCredential }
      : {}),
    config,
    hookSources,
    contributionSources: options.contributionSources,
    skillRoots: options.skillRoots,
    pluginSkills: deps.pluginSkills,
    permissionMode: options.permissionMode,
    baselinePermissionAllow: options.baselinePermissionAllow,
    maxTurns: options.maxTurns,
    ...(options.toolExecutionPolicy !== undefined
      ? { toolExecutionPolicy: options.toolExecutionPolicy }
      : {}),
    permissionHandler: deps.permissionHandler,
    ...(deps.askHandler ? { askHandler: deps.askHandler } : {}),
    resumeSessionId: deps.resumeSessionId,
    forkSession: options.forkSession,
    // The store this session persists to is where `/fork` writes the copy a job resumes.
    ...(options.sessionStore !== undefined ? { resumeSessionStore: options.sessionStore } : {}),
    ...(options.sessionStore !== undefined ? { checkpointHistory: deps.checkpointHistory } : {}),
    ...(options.sessionLogSink !== undefined ? { sessionLogSink: options.sessionLogSink } : {}),
    ...(options.transcriptPath !== undefined ? { transcriptPath: options.transcriptPath } : {}),
    onTextDelta: deps.onTextDelta,
    ...(deps.onThinkingDelta !== undefined ? { onThinkingDelta: deps.onThinkingDelta } : {}),
    onContextUpdate: deps.onContextUpdate,
    onCompactEvent: deps.onCompactEvent,
    onToolExecution: deps.onToolExecution,
    onProviderCall: deps.onProviderCall,
    bare: options.bare,
    ...(options.orgPolicy?.disableAutoMode === true ? { disableAutoMode: true } : {}),
    ...(options.skipConfiguredHooks === true ? { skipConfiguredHooks: true } : {}),
    disableBuiltInHookExecutors: options.disableBuiltInHookExecutors,
    commandHookShell: options.commandHookShell,
    allowedTools: options.allowedTools,
    deniedTools: options.deniedTools,
    model: options.model,
    ...(options.contextMaxTokens !== undefined
      ? { contextMaxTokens: options.contextMaxTokens }
      : {}),
    ...(options.effort !== undefined ? { effort: options.effort } : {}),
    appendSystemPrompt: options.appendSystemPrompt,
    ...(options.outputStyle !== undefined ? { outputStyle: options.outputStyle } : {}),
    ...(options.persona !== undefined ? { persona: options.persona } : {}),
    ...(options.systemPrompt ? { systemPrompt: options.systemPrompt } : {}),
    language: options.language,
    backgroundTaskRunners: options.backgroundTaskRunners,
    subagentHookEnvironmentNames: options.subagentHookEnvironmentNames,
    observerFailureWarningCode: options.observerFailureWarningCode,
    ...(options.toolCallHandoff !== undefined ? { toolCallHandoff: options.toolCallHandoff } : {}),
    subagentRunnerFactory: options.subagentRunnerFactory,
    ...(options.modelAliases !== undefined ? { modelAliases: options.modelAliases } : {}),
    // Composition-root-contributed subagent definitions (capability packs).
    ...(options.agentDefinitions ? { agentDefinitions: options.agentDefinitions } : {}),
    ...(options.agentDefinitionRoots !== undefined
      ? { agentDefinitionRoots: options.agentDefinitionRoots }
      : {}),
    ...(options.pluginDirectories !== undefined
      ? { pluginDirectories: options.pluginDirectories }
      : {}),
    ...(options.commandModules ? { commandModules: options.commandModules } : {}),
    ...(checkpointStore !== undefined ? { editCheckpointRecorder: checkpointStore } : {}),
    ...(options.reversibleExecution ? { reversibleExecution: options.reversibleExecution } : {}),
    ...interactiveSandboxOptions(options, deps.sandboxSnapshotId),
    ...interactivePresetOptions(options),
    ...(options.memoryStore ? { memoryStore: options.memoryStore } : {}),
    ...(options.agentName ? { agentName: options.agentName } : {}),
    ...(options.activePresetId !== undefined ? { activePresetId: options.activePresetId } : {}),
    ...(options.enableParallelSubagents !== undefined
      ? { enableParallelSubagents: options.enableParallelSubagents }
      : {}),
    ...(options.selfVerification !== undefined
      ? { selfVerification: options.selfVerification }
      : {}),
    ...(options.additionalTools ? { additionalTools: options.additionalTools } : {}),
    ...(options.defaultTools ? { defaultTools: options.defaultTools } : {}),
    ...(options.responseFormat ? { responseFormat: options.responseFormat } : {}),
    // The extension port; dropping it here is the defect this stage fixed.
    ...(options.guardrails ? { guardrails: options.guardrails } : {}),
    ...(deps.peerReply !== undefined ? { peerReply: deps.peerReply } : {}),
    ...(deps.peerSendFile !== undefined ? { peerSendFile: deps.peerSendFile } : {}),
    commandDescriptors: deps.commandDescriptors,
    ...(deps.commandSemanticRoles ? { commandSemanticRoles: deps.commandSemanticRoles } : {}),
    ...(deps.commandDescriptors.length > 0
      ? {
          modelCommandExecutor: deps.executeModelCommand,
          modelCommandToolPrefix: options.modelCommandToolPrefix,
          isModelCommandInvocable: deps.isModelCommandInvocable,
        }
      : {}),
  });

  if (options.resumeAdmissionSignal?.aborted === true) {
    void created.session.shutdown({ reason: 'other' }).catch(() => undefined);
    options.resumeAdmissionSignal.throwIfAborted();
  }

  applyForkedSystemPrompt(created.session, {
    // A `/cd` target keeps the recorded prompt like a fork does.
    isFork: options.forkSession === true || options.workspaceMovedFrom !== undefined,
    restoredSystemPrompt: deps.restoredSystemPrompt,
    restoredSystemPromptManifest: deps.restoredSystemPromptManifest,
    explicitSystemPrompt: options.systemPrompt,
  });

  if (deps.pendingRestoreConversation) {
    created.session.restoreConversation(deps.pendingRestoreConversation);
  } else if (deps.pendingRestoreMessages) {
    const managedOwner = deps.pendingManagedRestoreOwner;
    const provider = managedOwner === undefined ? undefined : created.session.getExecutionProvider();
    if (
      managedOwner !== undefined &&
      provider !== undefined &&
      executionCapabilities(provider).continuation === 'restartable'
    ) {
      created.session.restoreConversation({
        ...managedOwner,
        messages: deps.pendingRestoreMessages,
      });
    } else {
      for (const msg of deps.pendingRestoreMessages) injectSavedMessage(created.session, msg);
      created.session.syncContextFromHistory();
    }
  }

  return {
    session: created.session,
    agentsFileEntries: created.agentsFileEntries,
    projectNotesFileEntries: created.projectNotesFileEntries,
    rebuildSystemMessage: created.rebuildSystemMessage,
    autoCompactThresholdSource,
  };
}
