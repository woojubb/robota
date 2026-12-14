import type {
  IToolAppView,
  TProviderCallObservation,
  TUniversalMessagePart,
} from '@robota-sdk/agent-core';
import type { IPathProtectionPolicy } from '@robota-sdk/agent-core';
import type { TModelAliases } from './model-aliases.js';
import type { IAgentDefinition } from '../agents/agent-definition-types.js';
import type { ICapabilityDescriptor } from '../capabilities/types.js';
import type { IEditCheckpointRecorder } from '../checkpoints/edit-checkpoint-types.js';
import type { ICommand, ISystemCommandSemanticRoles } from '../command-api/index.js';
import type { ICommandResult } from '../commands/system-command.js';
import type { IResolvedConfig } from '../config/config-types.js';
import type { ILoadedContext } from '../context/context-loader.js';
import type { IOutputStylePrompt } from '../context/output-style-prompt.js';
import type { IProjectInfo } from '../context/project-detector.js';
import type { ISystemPromptParams } from '../context/system-prompt-builder.js';
import type { IPeerReplyPort } from '../tools/peer-reply-tool.js';
import type { IPeerSendFilePort } from '../tools/peer-send-file-tool.js';
import type { IContributionSource } from '../contributions/index.js';
import type { IFrameworkHost } from '../host/framework-host.js';
import type { ISkillRootDescriptor } from '../commands/skill-source.js';
import type { TSessionFactory } from '../hooks/agent-executor.js';
import type { TProviderFactory } from '../hooks/prompt-executor.js';
import type { IInteractiveSessionStore } from '../interactive/session-store-types.js';
import type { IReversibleExecutionOptions } from '../reversible-execution/index.js';
import type { TSubagentRunnerFactory } from '../subagents/in-process-subagent-runner.js';
import type {
  IAIProvider,
  IContextWindowState,
  IToolWithEventService,
  IHookTypeExecutor,
  TExecutionProvider,
  TGuardrail,
  TPermissionMode,
  TProviderOwnership,
  TModelEffortSelection,
  TToolArgs,
  IUserInteraction,
} from '@robota-sdk/agent-core';
import type { IResponseFormatConfig } from '@robota-sdk/agent-core';
import type { IBackgroundTaskRunner } from '@robota-sdk/agent-executor';
import type { ICompactEvent } from '@robota-sdk/agent-interface/session';
import type {
  IExecutionJournalStore,
  Session,
  ISessionOptions,
  ITerminalOutput,
  TPermissionHandler,
  TPermissionResult,
  ISessionLogger,
  TAutoCompactThreshold as TSessionAutoCompactThreshold,
} from '@robota-sdk/agent-session';
import type { ISandboxClient } from '@robota-sdk/agent-tools';
import type { IToolCallHandoffPolicy } from './tool-call-handoff-types.js';
import type {
  IComposedSystemPrompt,
  IProductPromptSection,
} from '../context/system-prompt-types.js';

/**
 * The session-level structured-output option is the provider contract's own
 * `responseFormat` — including `json_schema` — so a product flag such as `--json-schema` is routed as
 * structured policy (provider capability, fallback, validation are not decided here) and never as
 * prose.
 */
export type TSessionResponseFormat = IResponseFormatConfig;

/** The journals of every session a host keeps and its proof, per session, that this process writes them. */
export interface ISessionJournalSource {
  readonly journals: IExecutionJournalStore;
  readonly assertWriter: (sessionId: string) => void;
}

/**
 * The threshold vocabulary is owned by agent-session. This is the framework's OWN name
 * for it — an SDK-owned facade, not a pass-through re-export of the owner's binding — because
 * `agent-command` reads it and depends on this package rather than on agent-session.
 */
export type TAutoCompactThreshold = TSessionAutoCompactThreshold;
export type TSessionOptionsWithAutoCompact = ISessionOptions & {
  autoCompactThreshold?: TAutoCompactThreshold;
};
export type TSessionConstructorWithAutoCompact = new (
  options: TSessionOptionsWithAutoCompact,
) => Session;

export type {
  IToolCallHandoffProvenance,
  IToolCallHandoffPolicy,
} from './tool-call-handoff-types.js';

/** Options for the createSession factory */
export interface ICreateSessionOptions {
  /** The platform this session runs on; `{}` is a host with nothing to lend. See `IFrameworkHost`. */
  host: IFrameworkHost;
  readonly pathProtection?: IPathProtectionPolicy;
  /** Additive response style; it never replaces framework, project, permission, or capability sections. */
  outputStyle?: IOutputStylePrompt;
  /** Resolved CLI configuration (model, API key, permissions) */
  config: IResolvedConfig;
  /** Host-selected permission patterns independent of config and the active preset. */
  baselinePermissionAllow?: readonly string[];
  /** The absolute working directory used for project context, skills, and agent definitions. */
  cwd: string;
  /** Explicit contribution sources; absence means no skill or agent-definition file access. */
  contributionSources?: readonly IContributionSource[];
  /** Ordered skill and legacy-command roots selected by the host; absence disables file discovery. */
  skillRoots?: readonly ISkillRootDescriptor[];
  /** Skills from the bundle plugins the session may load; a skill-root skill of the same name wins. */
  pluginSkills?: readonly ICommand[];
  /** Loaded AGENTS.md / CLAUDE.md context */
  context: ILoadedContext;
  /** Terminal I/O for permission prompts */
  terminal: ITerminalOutput;
  /** Project metadata for system prompt */
  projectInfo?: IProjectInfo;
  /** Initial permission mode (defaults to config.defaultTrustLevel → mode mapping) */
  permissionMode?: TPermissionMode;
  /** Maximum number of agentic turns per run() call. Undefined = unlimited. */
  maxTurns?: number;
  /** Optional session store for persistence */
  sessionStore?: IInteractiveSessionStore;
  /** Strict checkpoint supplied by the owner of an interactive session record. */
  checkpointHistory?: () => void;
  /**
   * The interactive-session record store a subagent RESUMES a `resumeSessionId` from — the
   * store `/fork` wrote the copy to. Read-only at the runner; distinct from `sessionStore`, which is
   * the underlying `Session`'s own persistence seam and would make the runtime a second writer of the
   * same records. Absent ⇒ a fork job cannot restore its record and fails, stated as such.
   */
  resumeSessionStore?: IInteractiveSessionStore;
  /**
   * Inject a pre-constructed provider (used by tests to avoid real API calls). A managed execution
   * provider is accepted; the session then omits the provider timeout, refuses subagents, and
   * runs side requests only on `helperProvider`.
   */
  provider?: TExecutionProvider;
  /**
   * The durable journals a managed `provider` cannot run without, and the per-session proof that
   * this process may write them. The Session holds its own journal; the host that owns the record
   * supplies the proof.
   */
  journalSource?: ISessionJournalSource;
  /**
   * Explicit model-step provider for side requests (permission classification, naming) when
   * `provider` is managed. It is never inferred from environment variables or defaults, and a
   * managed provider is refused here.
   */
  helperProvider?: IAIProvider;
  /**
   * Whether the session closes `provider` when it shuts down. A host that builds one provider for
   * several sessions passes `'borrowed'` and closes it itself; absent, the session owns it.
   */
  providerOwnership?: TProviderOwnership;
  /** Custom permission handler (overrides terminal-based prompts, used by Ink UI) */
  permissionHandler?: TPermissionHandler;
  /** Host-authorized persistence for a project permission approved by the user. */
  persistProjectPermission?: (scope: string) => void;
  /**
   * Injected "ask the user" port: forwarded into the session/agent so model-invoked tools
   * (AskUserQuestion) can solicit a structured answer. Absent headless.
   */
  ask?: IUserInteraction['ask'];
  /** Callback for text deltas — enables streaming text to the UI in real-time */
  onTextDelta?: (delta: string) => void;
  /** Callback for reasoning text a provider streams while it thinks; never part of the reply */
  onThinkingDelta?: (delta: string) => void;
  /** Callback when context window usage is refreshed */
  onContextUpdate?: (state: IContextWindowState) => void;
  /** Custom prompt-for-approval function (injected from CLI) */
  promptForApproval?: (
    terminal: ITerminalOutput,
    toolName: string,
    toolArgs: TToolArgs,
  ) => Promise<TPermissionResult>;
  /** Additional tools to register beyond the defaults (e.g. agent-tool) */
  additionalTools?: IToolWithEventService[];
  /** Host-selected resource/dependency policy, independent of permission admission. */
  toolExecutionPolicy?: ISessionOptions['toolExecutionPolicy'];
  /**
   * REPLACES the host's default tool tier (`host.createDefaultTools`) for this session; `[]`
   * suppresses every default so a product's capability packs can own the whole tool surface. Mirrors
   * the `builtInAgents` seam for subagents. Absent ⇒ the tier the host builds for the session,
   * or none when the host lends no `createDefaultTools`. The injected tools are used as given — the framework cannot re-bind the session
   * context (`cwd`/`sandboxClient`) onto an already-constructed tool, so an injected replacement for a
   * context-sensitive default must carry that context itself.
   */
  defaultTools?: readonly IToolWithEventService[];
  /** Include the `report_goal_status` completion-signal tool (interactive sessions). */
  includeGoalTool?: boolean;
  /** Include the structured self-paced loop decision signal for an interactive session. */
  includeSessionLoopDecisionTool?: boolean;
  /** Include `peer_reply` over this port. The permission policy offers it only in a peer turn. */
  peerReply?: IPeerReplyPort;
  /** Include `peer_send_file` over this port. The permission policy never offers it in a peer turn. */
  peerSendFile?: IPeerSendFilePort;
  /** Additional background task runners composed by the runtime shell. */
  backgroundTaskRunners?: IBackgroundTaskRunner[];
  /** Host-selected code for background observer process warnings. */
  observerFailureWarningCode?: string;
  /** Host-selected environment aliases for subagent lifecycle hooks. */
  subagentHookEnvironmentNames?: {
    readonly agentId?: string;
    readonly agentType?: string;
  };
  /**
   * When set AND a `tool-invocation` runner is present in `backgroundTaskRunners`,
   * `buildToolCallHandoff` (`create-session-runtime.ts`) replaces each named tool in the
   * session-local tool list with a wrapper that hands a call exceeding `thresholdMs` to a
   * `tool-invocation` background task. Absent ⇒ no wrapping (unchanged behavior).
   */
  toolCallHandoff?: IToolCallHandoffPolicy;
  /** Runtime shell override for subagent execution. Defaults to the SDK in-process runner. */
  subagentRunnerFactory?: TSubagentRunnerFactory;
  /** Enable agent tool, agent definitions, and subagent runtime wiring for this session. */
  enableAgentRuntime?: boolean;
  /**
   * Subagent definitions contributed by the composition root (e.g. a capability pack merged by
   * `assembleProduct`). They compose INTO the built-in tier ahead of `BUILT_IN_AGENTS`, so precedence runs
   * discovered project/user definitions > these > `BUILT_IN_AGENTS`. Absent ⇒ the built-ins alone
   * (unchanged behavior). Only consulted when the agent runtime is active.
   */
  agentDefinitions?: readonly IAgentDefinition[];
  /** Ordered host-owned relative directories for discovered agent definitions. Absence disables discovery. */
  agentDefinitionRoots?: readonly string[];
  /**
   * Preset execution capability: when true the assembly turns on `enableAgentRuntime`
   * so subagent/background dispatch is active for this session. Threaded from the
   * preset's `enableParallelSubagents` flag.
   */
  enableParallelSubagents?: boolean;
  /**
   * Preset execution capability: when true the framework composes a verify-before-done
   * self-verification section into the system prompt, as a normal
   * priority-sorted `source: 'self-verification'` section.
   */
  selfVerification?: boolean | string;
  /** Callback when a tool starts or finishes execution — enables real-time tool display in UI */
  onToolExecution?: (event: {
    type: 'start' | 'end';
    toolName: string;
    toolArgs?: TToolArgs;
    success?: boolean;
    denied?: boolean;
    toolResultData?: string;
    toolResultParts?: TUniversalMessagePart[];
    executionId?: string;
    /** The source's view of the result, for a surface that can host one; never model context. */
    view?: IToolAppView;
  }) => void;
  /** Callback when a provider call settles with its cost final; see `ISessionOptions.onProviderCall`. */
  onProviderCall?: (observation: TProviderCallObservation) => void;
  /** Callback when context is compacted */
  onCompact?: (summary: string) => void;
  /** Callback with structured compaction metadata */
  onCompactEvent?: (event: ICompactEvent) => void;
  /** Instructions to include in the compaction prompt (e.g. from CLAUDE.md) */
  compactInstructions?: string;
  /**
   * Concrete remediation wording for the core's hard-capacity notice, forwarded to the
   * session's ConversationAgent config. Absent ⇒ derived from the composed command set (see
   * `deriveContextCapacityHint`); if that yields nothing, the neutral core default applies.
   */
  contextCapacityHint?: string;
  /** Auto-compact threshold as a 0-1 fraction. Set false to disable automatic compaction. */
  autoCompactThreshold?: TAutoCompactThreshold;
  /** Custom system prompt builder function */
  systemPromptBuilder?: (params: ISystemPromptParams) => string;
  /** Custom tool descriptions for the system prompt */
  toolDescriptions?: string[];
  /** Session logger — injected for pluggable session event logging. */
  sessionLogger?: ISessionLogger;
  /** Trusted host projection of the session transcript path for hook compatibility. */
  transcriptPath?: string;
  /** Provider factory for prompt hook executors (DI). */
  providerFactory?: TProviderFactory;
  /** Session factory for agent hook executors (DI). */
  sessionFactory?: TSessionFactory;
  /** Additional hook type executors beyond the defaults (prompt, agent). */
  additionalHookExecutors?: IHookTypeExecutor[];
  /** Host-selected executable for the built-in command hook executor. */
  commandHookShell?: string;
  /** Explicitly omit the built-in command and HTTP hook executors. */
  disableBuiltInHookExecutors?: boolean;
  /**
   * Registered guardrails (name → guardrail function). When present, a
   * `GuardrailExecutor` is added to the hook executors so a `{ type: 'guardrail' }` hook definition
   * runs the set in parallel and fails the turn fast. The POLICY is the consumer's; the mechanism is
   * neutral.
   */
  guardrails?: Record<string, TGuardrail>;
  /** Override session ID (used when resuming a session to reuse the original ID) */
  sessionId?: string;
  /** Pre-approved tool names — added to permissions.allow as ToolName(*) patterns. */
  allowedTools?: readonly string[];
  /** Denied tool names — added to permissions.deny as ToolName(*) patterns. denied > allowed. */
  deniedTools?: readonly string[];
  /**
   * The model for this session. Takes precedence over the current provider profile's model; when
   * neither names one, assembly fails by name: the framework has no default model.
   */
  model?: string;
  /**
   * Short model names for agent definitions, by provider name (see `TModelAliases`). The host that
   * knows which vendors it composes injects them; without a map a definition's model name is sent
   * as written.
   */
  modelAliases?: TModelAliases;
  /**
   * Reasoning-effort selection for this session, threaded to the provider request builder.
   * Resolved from a preset's `effort`. When unset, Core preserves `auto` so the
   * adapter can use the selected model's documented default.
   */
  effort?: TModelEffortSelection;
  /**
   * Sampling temperature and output cap. Same shape as `effort` one line up, and the same
   * cause — the live `/preset` path applied both through `applyModelOptions` and startup applied
   * neither, so one session held two answers for the same preset depending on when it was chosen.
   */
  temperature?: number;
  maxOutputTokens?: number;
  /** The host's context budget. It wins over the window the provider declares and survives model changes. */
  contextMaxTokens?: number;
  /** Text to append to the generated system prompt. */
  appendSystemPrompt?: string;
  /**
   * A PRESET-supplied system prompt, composed as a priority-4 section above persona.
   *
   * Distinct from `systemPrompt`, which REPLACES the composed prompt. A preset pointing at that seam
   * would silently drop the AGENTS.md, project-notes, skill and capability sections — context the
   * person choosing a preset did not ask to lose. Owner decision 2026-08-20: seed, do not replace.
   */
  presetSystemPrompt?: string;
  /**
   * Sections the PRODUCT contributes to the composed prompt, in list order, just above any preset
   * system prompt. Static for the session: every rebuild (persona, preset prompt, output style,
   * language, context-file refreshes) carries them unchanged, so a live preset switch cannot drop
   * them the way it replaces `presetSystemPrompt`. Not applied when the caller supplies a replacement
   * prompt — that seam returns text only and composes no sections.
   */
  productSections?: readonly IProductPromptSection[];
  /** Preset persona block composed as a `source: 'persona'` system-prompt section (priority 5). */
  persona?: string;
  /** Model command execution bridge. */
  modelCommandExecutor?: (command: string, args: string) => Promise<ICommandResult | null>;
  /** Host-selected prefix for projected command tool names. */
  modelCommandToolPrefix?: string;
  /** Predicate for commands allowed through the model command execution bridge. */
  isModelCommandInvocable?: (command: string) => boolean;
  /** Model-visible command descriptors. */
  commandDescriptors?: ICapabilityDescriptor[];
  /** Semantic roles resolved from the selected executable command set. Omitted means all absent. */
  commandSemanticRoles?: ISystemCommandSemanticRoles;
  /** Recorder used to snapshot files before Write/Edit tools mutate them. */
  editCheckpointRecorder?: IEditCheckpointRecorder;
  /** Opt-in local-first reversible execution policy for write/shell tools. */
  reversibleExecution?: IReversibleExecutionOptions;
  /** No `auto` permission mode: the session gets no classifier and refuses the mode. */
  disableAutoMode?: boolean;
  /** Optional provider sandbox client used by sandbox-aware built-in tools. */
  sandboxClient?: ISandboxClient;
  /**
   * The NAME a child process uses to rebuild a sandbox like this one.
   *
   * A live client cannot cross a process boundary. `(type, snapshotId)` can: the type selects a
   * factory the composition root registered on the worker side, and the snapshot is a provider-owned
   * reference `sandboxClient.snapshot()` returned. Carried beside the client rather than derived
   * from it, because a client's class name is not a registry key and guessing one would be the
   * silent half-capability this is here to prevent.
   *
   * Absent alongside a `sandboxClient` ⇒ the sandbox does NOT cross to a child-process subagent, and
   * `assertChildProcessSubagentsCanReproduce` says so at the composition root rather than letting a
   * child run un-sandboxed while looking sandboxed.
   */
  sandboxType?: string;
  /** Name reported to the underlying ConversationAgent agent config. Defaults to 'agent'. */
  agentName?: string;
  /** Active preset id selected at startup (runtime state). Defaults to 'default'. */
  activePresetId?: string;
  /** Request structured output from the provider for this session (incl. `json_schema`). */
  responseFormat?: TSessionResponseFormat;
}

/** Result of createSession — session instance plus a system-message rebuilder for context refresh. */
export interface ICreateSessionResult {
  session: Session;
  /**
   * Rebuild the system message using updated context strings.
   * Called by staleness detection when AGENTS.md or CLAUDE.md files change between turns.
   * An optional `overrides.persona` re-applies a preset persona to the live prompt;
   * An optional `overrides.selfVerification` toggles the verify-before-done section.
   * Either override is retained for subsequent (override-less) rebuilds.
   */
  rebuildSystemMessage: (
    agentsMd: string,
    projectNotesMd: string,
    overrides?: {
      memoryMd?: string;
      outputStyle?: IOutputStylePrompt;
      persona?: string;
      selfVerification?: boolean | string;
      language?: string;
      presetSystemPrompt?: string;
    },
  ) => IComposedSystemPrompt;
}
