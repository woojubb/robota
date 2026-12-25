import type {
  IToolAppView,
  TProviderCallObservation,
  TUniversalMessagePart,
  TProviderCredentialResolver,
} from '@robota-sdk/agent-core';
/**
 * The INTERNAL async-init option shape.
 *
 * Split out of `interactive-session-options.ts`. That file held three interfaces
 * restating one option list — the public standard arm, the injected arm, and this — so every preset
 * field had to be added three times. The split is by responsibility: what a CALLER may pass lives there, what the async init hands onward
 * lives here.
 *
 * Re-exported from the original module, so no consumer has to know it moved.
 */

import type { ICommand } from '../command-api/types.js';
import type { IInteractiveSessionStore } from './session-store-types.js';
import type { TInteractivePermissionHandler } from './types.js';
import type { IAgentDefinition } from '../agents/agent-definition-types.js';
import type { IPeerReplyPort } from '../tools/peer-reply-tool.js';
import type { IPeerSendFilePort } from '../tools/peer-send-file-tool.js';
import type { TSessionResponseFormat } from '../assembly/create-session-types.js';
import type { TSessionProviderOptions } from '../assembly/session-provider-options.js';
import type { ICreateSessionOptions } from '../assembly/index.js';
import type { ICapabilityDescriptor } from '../capabilities/types.js';
import type { IEditCheckpointRecorder } from '../checkpoints/edit-checkpoint-types.js';
import type {
  ICommandModule,
  ICommandResult,
  ISystemCommandSemanticRoles,
} from '../commands/index.js';
import type { IHookDefinitionSource } from '../config/config-merge.js';
import type { IResolvedConfig } from '../config/config-types.js';
import type { IHostSettingsSource, IProjectSettingsPath } from '../config/settings-source.js';
import type { IContributionSource } from '../contributions/index.js';
import type { IFrameworkHost } from '../host/framework-host.js';
import type { ISkillRootDescriptor } from '../commands/skill-source.js';
import type { IOutputStylePrompt } from '../context/output-style-prompt.js';
import type { IMemoryStore } from '../memory/types.js';
import type { IReversibleExecutionOptions } from '../reversible-execution/index.js';
import type { TModelAliases } from '../assembly/model-aliases.js';
import type { TSubagentRunnerFactory } from '../subagents/index.js';
import type { TWorkspaceProjectAccess } from '../workspace-trust/index.js';
import type { TGuardrail } from '@robota-sdk/agent-core';
import type {
  IContextWindowState,
  IToolWithEventService,
  IUserInteraction,
  TToolArgs,
} from '@robota-sdk/agent-core';
import type { IBackgroundTaskRunner } from '@robota-sdk/agent-executor';
import type { ICompactEvent } from '@robota-sdk/agent-interface/session';
import type { ISessionLogSink } from '@robota-sdk/agent-session';
import type { ISandboxClient, IWorkspaceManifest } from '@robota-sdk/agent-tools';

/** Standard construction: cwd + provider. Config/context loaded internally. */

export type IInitOptions = IInitOptionsBase & TSessionProviderOptions;

export interface IInitOptionsBase {
  /** Revokes an owner-approved restore before initialization effects continue. */
  resumeAdmissionSignal?: AbortSignal;
  /** The platform the session runs on, carried from the construction options. */
  host: IFrameworkHost;
  /** Additive response style applied to the composed system prompt. */
  outputStyle?: IOutputStylePrompt;
  cwd: string;
  /** The proof, per session, that this process may write the journals `execution.journals` names. */
  assertJournalWriter?: (sessionId: string) => void;
  projectAccess?: TWorkspaceProjectAccess;
  projectSettingsPaths?: readonly IProjectSettingsPath[];
  baselinePermissionAllow?: readonly string[];
  /** Host-selected default task-context directory; resolved settings may override or disable it. */
  taskContext?: IResolvedConfig['taskContext'];
  userSettingsSources?: readonly IHostSettingsSource[];
  environment?: Readonly<Record<string, string | undefined>>;
  resolveProviderCredential?: TProviderCredentialResolver;
  contributionSources?: readonly IContributionSource[];
  skillRoots?: readonly ISkillRootDescriptor[];
  /** The plugin skills the session loaded when it was built. */
  pluginSkills?: readonly ICommand[];
  permissionMode?: ICreateSessionOptions['permissionMode'];
  /** Unified ask renderer, forwarded into the session as the model-question tool seam. */
  askHandler?: IUserInteraction['ask'];
  maxTurns?: number;
  permissionHandler?: TInteractivePermissionHandler;
  resumeSessionId?: string;
  forkSession?: boolean;
  /** The record store a spawned fork job restores its `resumeSessionId` from. */
  resumeSessionStore?: IInteractiveSessionStore;
  /** The interactive record owner's strict save before provider or tool effects. */
  checkpointHistory?: () => void;
  /** Explicit session-log sink; absence disables diagnostic project logging. */
  sessionLogSink?: ISessionLogSink;
  /** Trusted host-only path projection for hook compatibility. */
  transcriptPath?: string;
  onTextDelta: (delta: string) => void;
  onThinkingDelta?: (delta: string) => void;
  onContextUpdate?: (state: IContextWindowState) => void;
  onCompactEvent?: (event: ICompactEvent) => void;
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
  /** A provider call of the session settled with its cost final; see `ISessionOptions.onProviderCall`. */
  onProviderCall?: (observation: TProviderCallObservation) => void;
  /** Skip AGENTS.md/CLAUDE.md loading and plugin discovery. */
  bare?: boolean;
  /**
   * Run no hook the settings layers declare. With `bare` and empty contribution sources this is how
   * a host starts a session with every customization off, to rule one out.
   */
  skipConfiguredHooks?: boolean;
  /** Omit the built-in command and HTTP hook executors. */
  disableBuiltInHookExecutors?: boolean;
  commandHookShell?: string;
  /** Pre-approved tool names passed to createSession. */
  allowedTools?: readonly string[];
  /** Denied tool names — added to permissions.deny. denied > allowed. */
  deniedTools?: readonly string[];
  /** Override the model from config. When set, takes precedence over config.provider.model. */
  model?: string;
  /**
   * Reasoning-effort dial resolved from the active preset. Without this key a preset's
   * `effort` reaches nothing at startup while `/preset` applies it mid-session.
   * Typed FROM the seam, not re-declared beside it — that is how the two drift apart again.
   */
  effort?: ICreateSessionOptions['effort'];
  temperature?: number;
  maxOutputTokens?: number;
  /** The host's context budget. It wins over the window the provider declares and survives model changes. */
  contextMaxTokens?: number;
  /** Text to append to the system prompt. */
  appendSystemPrompt?: string;
  /** Preset persona block composed as a `source: 'persona'` system-prompt section (priority 5). */
  persona?: string;
  /** Replace the entire system prompt with this string. Takes precedence over the default builder. */
  systemPrompt?: string;
  presetSystemPrompt?: string;
  /** The product's own prompt sections; see `ICreateSessionOptions.productSections`. */
  productSections?: ICreateSessionOptions['productSections'];
  /** Override config language (e.g., "ko", "en"). Injected into system prompt. */
  language?: string;
  /** Runtime-composed background task runners. */
  backgroundTaskRunners?: IBackgroundTaskRunner[];
  /** Hand a main-turn tool call exceeding its threshold to a background task. */
  toolCallHandoff?: ICreateSessionOptions['toolCallHandoff'];
  /** Runtime shell override for subagent execution. */
  subagentRunnerFactory?: TSubagentRunnerFactory;
  /** Short model names for agent definitions, by provider name; see `TModelAliases`. */
  modelAliases?: TModelAliases;
  /** Composition-root-contributed subagent definitions (see the standard options). */
  agentDefinitions?: readonly IAgentDefinition[];
  agentDefinitionRoots?: readonly string[];
  pluginDirectories?: { readonly user?: string; readonly project?: string };
  /** Optional command modules composed into this session. */
  commandModules?: readonly ICommandModule[];
  /** Model-visible command descriptors derived from the composed command executor. */
  commandDescriptors?: readonly ICapabilityDescriptor[];
  /** Role projection resolved once from the selected executable commands. */
  commandSemanticRoles?: ISystemCommandSemanticRoles;
  /** Model command execution bridge. */
  modelCommandExecutor?: (
    command: string,
    args: string,
    signal?: AbortSignal,
  ) => Promise<ICommandResult | null>;
  modelCommandToolPrefix?: string;
  subagentHookEnvironmentNames?: ICreateSessionOptions['subagentHookEnvironmentNames'];
  observerFailureWarningCode?: ICreateSessionOptions['observerFailureWarningCode'];
  /** Predicate for commands allowed through the model command execution bridge. */
  isModelCommandInvocable?: (command: string) => boolean;
  /** Preloaded config to avoid duplicate discovery when caller needs it too. */
  config?: IResolvedConfig;
  /** Internal settings-file provenance carried to the assembly refusal diagnostic. */
  hookSources?: readonly IHookDefinitionSource[];
  /** Recorder used to snapshot files before Write/Edit tools mutate them. */
  editCheckpointRecorder?: IEditCheckpointRecorder;
  /** Opt-in local-first reversible execution policy for write/shell tools. */
  reversibleExecution?: IReversibleExecutionOptions;
  /** No `auto` permission mode (an organization policy turned it off). */
  disableAutoMode?: boolean;
  /** Optional provider sandbox client used by sandbox-aware built-in tools. */
  sandboxClient?: ISandboxClient;
  /** The name a child process uses to rebuild a sandbox like this one. */
  sandboxType?: string;
  /**
   * Optional durable-memory store. When present, startup-memory injection reads through
   * it; absence leaves project memory inaccessible.
   */
  memoryStore?: IMemoryStore;
  /** Fresh-session workspace manifest applied through the sandbox client. */
  workspaceManifest?: IWorkspaceManifest;
  /** Sandbox target root for workspace manifest entries. Defaults to /workspace. */
  sandboxWorkspaceRoot?: string;
  /** Provider sandbox snapshot id to restore before replaying saved messages. */
  sandboxSnapshotId?: string;
  /** Name reported to the underlying ConversationAgent agent config. Defaults to 'agent'. */
  agentName?: string;
  /** Active preset id selected at startup (runtime state). Defaults to 'default'. */
  activePresetId?: string;
  /** Preset execution capability: activate agent runtime + subagent/background dispatch. */
  enableParallelSubagents?: boolean;
  /** Preset execution capability: run a post-task self-verification step. */
  selfVerification?: boolean | string;
  /** Additional tools registered alongside the default CLI tools. */
  additionalTools?: IToolWithEventService[];
  /** Scheduling is a current host decision, never restored permission or plugin authority. */
  toolExecutionPolicy?: ICreateSessionOptions['toolExecutionPolicy'];
  /** The session's answer route to a peer; its tool is offered only in a peer turn. */
  peerReply?: IPeerReplyPort;
  /** How the model sends a file to another session; every file asks the operator. */
  peerSendFile?: IPeerSendFilePort;
  /**
   * REPLACES the framework's `createDefaultTools()` tier; `[]` suppresses every framework
   * default so a product's capability packs can own the whole tool surface. Mirrors the
   * `builtInAgents` seam for subagents. Absent ⇒ unchanged behavior.
   */
  defaultTools?: readonly IToolWithEventService[];
  /** Guardrail REGISTRY (name → function); see create-session-projection. */
  guardrails?: Record<string, TGuardrail>;
  /** Request structured output from the provider for this session (incl. `json_schema`). */
  responseFormat?: TSessionResponseFormat;
}
