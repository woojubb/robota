import type { ICommandProductVocabulary } from '../command-api/host-context-types.js';
/**
 * Public option interfaces for InteractiveSession construction and configuration.
 *
 * IInteractiveSessionStandardOptions: standard construction (cwd + provider).
 * IInteractiveSessionInjectedOptions: test/advanced injection of a pre-built session.
 * IInitOptions: internal async init shape passed to createInteractiveSession().
 */

import type { IPromptHistoryOptions } from './interactive-session-prompt-history.js';
import type { ILivePromptTracePort } from './interactive-session-live-prompt-trace.js';
import type { ISessionActivity } from './session-activity.js';
import type { IInteractiveSessionRecord, IInteractiveSessionStore } from './session-store-types.js';
import type { IAgentDefinition } from '../agents/agent-definition-types.js';
import type { TSessionResponseFormat } from '../assembly/create-session-types.js';
import type { ICreateSessionOptions } from '../assembly/index.js';
import type { ICapabilityDescriptor } from '../capabilities/types.js';
import type { IEditCheckpointStore } from '../checkpoints/edit-checkpoint-types.js';
import type { IOrgPolicy } from '../command-api/org-policy/org-policy-types.js';
import type {
  ICommandHostAdapters,
  ICommandModule,
  ICommandResult,
  IRemoteCommandPolicy,
} from '../commands/index.js';
import type { IResolvedConfig } from '../config/config-types.js';
import type { IHostSettingsSource, IProjectSettingsPath } from '../config/settings-source.js';
import type { IContributionSource } from '../contributions/index.js';
import type { IFrameworkHost } from '../host/framework-host.js';
import type { ISkillRootDescriptor } from '../commands/skill-source.js';
import type { IOutputStylePrompt } from '../context/output-style-prompt.js';
import type { IAutomaticMemoryConfig } from '../memory/automatic-memory-types.js';
import type { IMemoryStore, IPerTurnRecallConfig } from '../memory/types.js';
import type { IReversibleExecutionOptions } from '../reversible-execution/index.js';
import type { TModelAliases } from '../assembly/model-aliases.js';
import type { TSubagentRunnerFactory } from '../subagents/index.js';
import type { IProviderErrorGuidance } from '../utils/error-humanizer.js';
import type { TShellExecFn } from '../utils/skill-prompt.js';
import type { TWorkspaceProjectAccess } from '../workspace-trust/index.js';
import type {
  TExecutionProvider,
  TGuardrail,
  TProviderCallObservation,
} from '@robota-sdk/agent-core';
import type {
  IAIProvider,
  TProviderDefinition,
  TProviderCredentialResolver,
  TProviderOwnership,
  IToolWithEventService,
} from '@robota-sdk/agent-core';
import type { IBackgroundTaskRunner } from '@robota-sdk/agent-executor';
import type { ITerminalHandoff } from '@robota-sdk/agent-interface/session';
import type {
  IAccessTokenVerifier,
  IAccessTokenVerifierConfig,
} from '@robota-sdk/agent-interface/transport';

/**
 * How the host builds an access-token verifier for one external-event grant. Set once, when the
 * session is built: opening a grant cannot supply a verifier, so each grant is checked against the
 * principal it pins.
 */
import type { ExternalEventGrantHistory } from './external-event-ingress.js';

export type TExternalEventVerifierFactory = (
  config: IAccessTokenVerifierConfig,
) => IAccessTokenVerifier;
import type { IExecutionJournalStore, Session } from '@robota-sdk/agent-session';
import type { ISessionLogSink } from '@robota-sdk/agent-session';
import type { ISandboxClient, IWorkspaceManifest } from '@robota-sdk/agent-tools';

/** Standard construction: cwd + provider. Config/context loaded internally. */
export interface IInteractiveSessionStandardOptions {
  /** The platform this session runs on; `{}` is a host with nothing to lend. See `IFrameworkHost`. */
  host: IFrameworkHost;
  /**
   * Every provider call of the session, once it settles, for a host that meters. A throwing callback
   * never affects the session.
   */
  onProviderCall?: (observation: TProviderCallObservation) => void;
  /** Host admission every start of model work in this session passes through. Absent, nothing is gated. */
  sessionActivity?: ISessionActivity;
  /** Additive response style applied to the composed system prompt. */
  outputStyle?: IOutputStylePrompt;
  cwd: string;
  /**
   * A managed execution provider is accepted. It runs the whole turn itself, so its turns go through
   * `executionJournals`; without that store a managed provider's turn is refused.
   */
  provider: TExecutionProvider;
  /**
   * Explicit model-step provider for side requests (naming, permission classification) when
   * `provider` is managed; never derived from the environment. See `ICreateSessionOptions`.
   */
  helperProvider?: IAIProvider;
  /**
   * Whether the session closes `provider` when it shuts down. A host that builds one provider for
   * several sessions passes `'borrowed'` and closes it itself; absent, the session owns it.
   */
  providerOwnership?: TProviderOwnership;
  /**
   * The durable journal the session's managed turns are written to and recovered from. Required for
   * a managed `provider`; a model-step provider never touches it.
   */
  executionJournals?: IExecutionJournalStore;
  /**
   * `provider` is a placeholder that never calls a model — a host started this session
   * without a configured provider (a served runtime's first run). `getStatusSnapshot()` reports it so
   * a client can show a setup screen instead of a composer, and `submit()` refuses a turn outright
   * instead of reaching the placeholder. Cleared once `/provider switch` (or the setup flow's own
   * hot-swap) puts a real provider in place — see `switchProvider`.
   */
  setupRequired?: boolean;
  /** Optional product-owned remediation for recognized provider errors; scoped to this session. */
  providerErrorGuidance?: IProviderErrorGuidance;
  /** Host-selected model-visible enclosure for attached file references. */
  promptFileReferenceTag?: string;
  /** Host-selected prefix for projected command tool names. */
  modelCommandToolPrefix?: string;
  subagentHookEnvironmentNames?: ICreateSessionOptions['subagentHookEnvironmentNames'];
  observerFailureWarningCode?: ICreateSessionOptions['observerFailureWarningCode'];
  /** Trusted-or-restricted project decision made by the host. Absence is Restricted. */
  projectAccess?: TWorkspaceProjectAccess;
  /** Host-selected project settings layers, admitted only through the current project authority. */
  projectSettingsPaths?: readonly IProjectSettingsPath[];
  /** Host-selected permission patterns retained across live preset switches. */
  baselinePermissionAllow?: readonly string[];
  /** Host-selected active-task directory; absence disables task-context discovery. */
  taskContext?: IResolvedConfig['taskContext'];
  /** Explicit user settings layers; absent means no ambient user file is read. */
  userSettingsSources?: readonly IHostSettingsSource[];
  /** Per-session host environment for resolving $ENV credential references. */
  environment?: Readonly<Record<string, string | undefined>>;
  /** Host-only asynchronous resolution; serialized settings retain credential references. */
  resolveProviderCredential?: TProviderCredentialResolver;
  /** Host-composed filesystem sources for skill activation; absence disables skill file reads. */
  contributionSources?: readonly IContributionSource[];
  /** Ordered host-owned roots scanned against the provided contribution sources. */
  skillRoots?: readonly ISkillRootDescriptor[];
  /** Host-selected bundle plugin directories; project plugins require trusted project access. */
  pluginDirectories?: { readonly user?: string; readonly project?: string };
  permissionMode?: ICreateSessionOptions['permissionMode'];
  maxTurns?: number;
  sessionStore?: IInteractiveSessionStore;
  /** Host kill switch: existing loops remain stored but cannot create, re-arm, or fire. */
  disableSessionLoops?: boolean;
  /** Host-owned live resolver for omitted `/loop` prompts; never needed for explicit prompts. */
  resolveDefaultLoopPrompt?: () => string;
  /** Explicit session-log sink; absence disables diagnostic project logging. */
  sessionLogSink?: ISessionLogSink;
  /** Optional host-owned, enqueue-only live prompt trace port; absent means no live projection. */
  livePromptTrace?: ILivePromptTracePort;
  /** Trusted host-only path projection for hook compatibility. */
  transcriptPath?: string;
  /** Explicit authority- and permission-backed edit checkpoint capability. */
  editCheckpointStore?: IEditCheckpointStore;
  sessionName?: string;
  /**
   * Name the session once, after its first turn, with its own provider, unless it already has
   * a name. Off unless set: a one-shot print run has no use for a title.
   */
  autoName?: boolean;
  resumeSessionId?: string;
  /**
   * The SHA-256 of the stored record bytes the owner accepted as theirs for `resumeSessionId`. Over a
   * store that seals, a resumed record must be verified as the owner's or be exactly these bytes
   * (which the session then adopts); anything else is refused. Ignored by a store that never seals.
   */
  acceptedDigest?: string;
  /** Revokes an owner-approved restore until initialization finishes. */
  resumeAdmissionSignal?: AbortSignal;
  /**
   * Called with the record the session is about to restore from — over a store that seals, the
   * claim's own read, after its gate — before anything in it is restored or started. A throw refuses
   * the resume with that error, and the session never comes to exist. For a host that must judge
   * the record the session actually runs, not an earlier look at the file.
   */
  checkRestoredRecord?: (record: IInteractiveSessionRecord) => void;
  forkSession?: boolean;
  /**
   * This session is the target of a `/cd` from this directory. The resumed record's
   * system prompt is kept (so a provider's prompt cache survives) and one message announces the new
   * directory and the instructions that now apply there.
   */
  workspaceMovedFrom?: string;
  /** Skip AGENTS.md/CLAUDE.md loading and plugin discovery. */
  bare?: boolean;
  /**
   * Run no hook the settings layers declare. With `bare` and empty contribution sources this is how
   * a host starts a session with every customization off, to rule one out.
   */
  skipConfiguredHooks?: boolean;
  /** Explicitly omit the built-in command and HTTP hook executors for this session and its children. */
  disableBuiltInHookExecutors?: boolean;
  /** Host-selected executable for command hooks. */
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
  /** `systemPrompt` REPLACES the composed prompt; `presetSystemPrompt` SEEDS it. */
  systemPrompt?: string;
  presetSystemPrompt?: string;
  /**
   * The product's own prompt sections, carried unchanged by every prompt rebuild — a live preset
   * switch replaces `presetSystemPrompt` but never these. Ignored when `systemPrompt` replaces the
   * whole prompt.
   */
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
  /**
   * Subagent definitions contributed by the composition root (e.g. the capability packs
   * `assembleProduct` merged). Composed INTO the built-in tier ahead of `BUILT_IN_AGENTS`; precedence is
   * discovered project/user definitions > these > `BUILT_IN_AGENTS`. Absent ⇒ unchanged behavior.
   */
  agentDefinitions?: readonly IAgentDefinition[];
  /** Ordered host-owned relative directories for discovered agent definitions. */
  agentDefinitionRoots?: readonly string[];
  /** Optional command modules composed into this session. */
  commandModules?: readonly ICommandModule[];
  /** Host adapters available to composed command modules. */
  commandHostAdapters?: ICommandHostAdapters;
  commandProductVocabulary?: ICommandProductVocabulary;
  /** Shell exec function for preprocessing `` !`cmd` `` patterns in skills — injected from composition root. */
  shellExec?: TShellExecFn;
  /**
   * Optional command-execution policy for remote-origin (`source==='remote'`) commands arriving over a
   * transport. **Allow by default** — local == remote; injected only so a consumer can opt into a restriction.
   */
  remoteCommandPolicy?: IRemoteCommandPolicy;
  /**
   * Transport-provided terminal-handoff capability. When present, the session can hand the
   * real terminal to a child process (e.g. `/shell`, `$EDITOR`) and restore the display. Absent /
   * `canHandoffTerminal === false` for transports with no interactive TTY (headless).
   */
  terminalHandoff?: ITerminalHandoff;
  /** Builds each external-event grant's verifier; absent, the session opens no grant. */
  externalEventVerifierFactory?: TExternalEventVerifierFactory;
  /**
   * The run's grant history, shared by every session a run builds: a session switch replays
   * no spent token and resets no rate. Absent, the history lives and ends with the session.
   */
  externalEventGrantHistory?: ExternalEventGrantHistory;
  /** Model-visible command descriptors derived from the composed command executor. */
  commandDescriptors?: readonly ICapabilityDescriptor[];
  /** Provider definitions for hot-swap via /provider switch. */
  providerDefinitions?: readonly TProviderDefinition[];
  /** Model command execution bridge. */
  modelCommandExecutor?: (command: string, args: string) => Promise<ICommandResult | null>;
  /** Predicate for commands allowed through the model command execution bridge. */
  isModelCommandInvocable?: (command: string) => boolean;
  /** Preloaded config to avoid duplicate discovery when caller needs it too. */
  config?: IResolvedConfig;
  /** Opt-in local-first reversible execution policy for write/shell tools. */
  reversibleExecution?: IReversibleExecutionOptions;
  /** Optional provider sandbox client used by sandbox-aware built-in tools. */
  sandboxClient?: ISandboxClient;
  /** The name a child process uses to rebuild a sandbox like this one. */
  sandboxType?: string;
  /**
   * Optional durable-memory store injected by the surface. Threads to startup-memory
   * injection; absence leaves project memory inaccessible.
   */
  memoryStore?: IMemoryStore;
  /**
   * Optional prompt-history projection. When present, every turn the owner typed is
   * appended (`{ at, sessionId, project, text }`) through the writer; absent ⇒ nothing is written.
   * Enablement and the project key are surface-owned.
   */
  promptHistory?: IPromptHistoryOptions;
  /**
   * Optional automatic post-turn memory-capture policy. When present, the dormant
   * capture pipeline is wired into the live turn (awaited in the controller's finally before persist),
   * gated by this policy (default reference policy = approval_required = queue). Absent ⇒ capture OFF.
   */
  automaticMemory?: IAutomaticMemoryConfig;
  /**
   * Optional per-turn durable-memory recall policy. When present, each turn recalls
   * query-relevant memory (query = the turn input) and injects it EPHEMERALLY into that turn's model call
   * (never persisted). Absent ⇒ recall OFF (startup-only injection, unchanged). The budget is surface-owned.
   */
  recallMemory?: IPerTurnRecallConfig;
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
  /** Organization policy for enforcing provider restrictions, command blocks, and API key rules. */
  orgPolicy?: IOrgPolicy;
  /** Additional tools registered alongside the default CLI tools. */
  additionalTools?: IToolWithEventService[];
  /** Scheduling is a current host decision, never restored permission or plugin authority. */
  toolExecutionPolicy?: ICreateSessionOptions['toolExecutionPolicy'];
  /**
   * REPLACES the host's default tool tier (`host.createDefaultTools`); `[]` suppresses every
   * default so a product's capability packs can own the whole tool surface. Mirrors the
   * `builtInAgents` seam for subagents. Absent ⇒ the tier the host builds, or none when it lends none.
   */
  defaultTools?: readonly IToolWithEventService[];
  /** Guardrail REGISTRY (name → function); see create-session-projection. */
  guardrails?: Record<string, TGuardrail>;
  /** Request structured output from the provider for this session (incl. `json_schema`). */
  responseFormat?: TSessionResponseFormat;
}

/** Test/advanced construction: inject pre-built session directly. */
export interface IInteractiveSessionInjectedOptions {
  session: Session;
  /** The platform this session runs on; `{}` is a host with nothing to lend. See `IFrameworkHost`. */
  host: IFrameworkHost;
  /**
   * Every provider call of the session, once it settles, for a host that meters. A throwing callback
   * never affects the session.
   */
  onProviderCall?: (observation: TProviderCallObservation) => void;
  /** Host admission every start of model work in this session passes through. Absent, nothing is gated. */
  sessionActivity?: ISessionActivity;
  /** Optional product-owned remediation for recognized provider errors; scoped to this session. */
  providerErrorGuidance?: IProviderErrorGuidance;
  promptFileReferenceTag?: string;
  modelCommandToolPrefix?: string;
  subagentHookEnvironmentNames?: ICreateSessionOptions['subagentHookEnvironmentNames'];
  observerFailureWarningCode?: ICreateSessionOptions['observerFailureWarningCode'];
  cwd: string;
  provider?: IAIProvider;
  /** See {@link IInteractiveSessionStandardOptions.helperProvider}. */
  helperProvider?: IAIProvider;
  /** See {@link IInteractiveSessionStandardOptions.executionJournals}. */
  executionJournals?: IExecutionJournalStore;
  /** See {@link IInteractiveSessionStandardOptions.setupRequired}. */
  setupRequired?: boolean;
  /** Trusted-or-restricted project decision made by the host. Absence is Restricted. */
  projectAccess?: TWorkspaceProjectAccess;
  userSettingsSources?: readonly IHostSettingsSource[];
  permissionMode?: ICreateSessionOptions['permissionMode'];
  maxTurns?: number;
  sessionStore?: IInteractiveSessionStore;
  /** Host kill switch: existing loops remain stored but cannot create, re-arm, or fire. */
  disableSessionLoops?: boolean;
  resolveDefaultLoopPrompt?: () => string;
  /** Explicit session-log sink; absence disables diagnostic project logging. */
  sessionLogSink?: ISessionLogSink;
  /** Optional host-owned, enqueue-only live prompt trace port; absent means no live projection. */
  livePromptTrace?: ILivePromptTracePort;
  /** Trusted host-only path projection for hook compatibility. */
  transcriptPath?: string;
  /** Explicit authority- and permission-backed edit checkpoint capability. */
  editCheckpointStore?: IEditCheckpointStore;
  sessionName?: string;
  /** See the standard options. */
  autoName?: boolean;
  resumeSessionId?: string;
  /** See the standard options. */
  acceptedDigest?: string;
  /** See the standard options. */
  resumeAdmissionSignal?: AbortSignal;
  /** See the standard options. */
  checkRestoredRecord?: (record: IInteractiveSessionRecord) => void;
  forkSession?: boolean;
  /** Optional command modules composed into this injected session. */
  commandModules?: readonly ICommandModule[];
  /** Host adapters available to composed command modules. */
  commandHostAdapters?: ICommandHostAdapters;
  commandProductVocabulary?: ICommandProductVocabulary;
  /** Transport-provided terminal-handoff capability (see standard options). */
  terminalHandoff?: ITerminalHandoff;
  /** Builds each external-event grant's verifier; absent, the session opens no grant. */
  externalEventVerifierFactory?: TExternalEventVerifierFactory;
  /**
   * The run's grant history, shared by every session a run builds: a session switch replays
   * no spent token and resets no rate. Absent, the history lives and ends with the session.
   */
  externalEventGrantHistory?: ExternalEventGrantHistory;
}

/** Union of standard and injected construction options. */
export type TInteractiveSessionOptions =
  IInteractiveSessionStandardOptions | IInteractiveSessionInjectedOptions;

/** Split out by responsibility; re-exported so no consumer has to know it moved. */
export type { IInitOptions } from './interactive-session-init-options.js';
