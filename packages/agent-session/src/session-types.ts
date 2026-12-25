import type {
  IToolAppView,
  TResolveInWorkspace,
  TUniversalMessagePart,
  BackgroundHooks,
} from '@robota-sdk/agent-core';
import type { IPathProtectionPolicy } from '@robota-sdk/agent-core';
/**
 * Session types — interfaces and type aliases for Session construction.
 */

import type { IPermissionClassifier } from './auto-mode-gate.js';
import type { TAutoCompactThreshold } from './context-window-tracker.js';
import type {
  TPermissionHandler,
  TPermissionResult,
  ITerminalOutput,
  ISpinner,
  ICommandSandboxApproval,
} from './permission-types.js';
import type { ISessionLogger } from './session-logger.js';
import type { ISessionJournalPort } from './execution-journal-store.js';
import type {
  IAIProvider,
  IManagedRunProvider,
  TProviderOwnership,
  IAgentConfig,
  IExecutionJournal,
  IContextWindowState,
  IToolWithEventService,
  TProviderCallObservation,
  IUserInteraction,
  TSessionEndReason,
  TPermissionMode,
  TBackgroundPermissionPolicy,
  TModelEffortSelection,
  TToolChoice,
  TToolArgs,
} from '@robota-sdk/agent-core';
import type {
  IHookTypeExecutor,
  IResponseFormatConfig,
  IRunTraceContext,
} from '@robota-sdk/agent-core';
import type {
  ICompactEvent,
  IInteractiveSessionStore,
  ISystemPromptManifest,
} from '@robota-sdk/agent-interface/session';

export type { ICompactEvent, TCompactTrigger } from '@robota-sdk/agent-interface/session';
export type { TPermissionHandler, TPermissionResult, ITerminalOutput, ISpinner };

/** Options for graceful session shutdown. */
export interface ISessionShutdownOptions {
  reason?: TSessionEndReason;
}

/** Everything a Session is built from except how it executes: see {@link TSessionExecution}. */
export interface ISessionCommonOptions {
  readonly pathProtection?: IPathProtectionPolicy;
  /** Pre-constructed tools to register with the agent */
  tools: IToolWithEventService[];
  /** Host-owned scheduling declarations; they do not grant tool permission or replay authority. */
  toolExecutionPolicy?: IAgentConfig['toolExecutionPolicy'];
  /**
   * Applies to a tool added after construction (`Session.addTools`) the wrappers the assembler
   * applied to `tools`, so a late tool is held to the same safety policy as one present from the
   * start. The permission gate is applied by the session itself either way.
   */
  wrapAddedTools?: (tools: IToolWithEventService[]) => IToolWithEventService[];
  /** Pre-built system message string */
  systemMessage: string;
  /** The sections `systemMessage` was composed from, when it was composed from sections. */
  systemPromptManifest?: ISystemPromptManifest;
  /** Terminal I/O for permission prompts */
  terminal: ITerminalOutput;
  /**
   * The session's execution root. REQUIRED.
   *
   * This field did not exist. `Session` read `process.cwd()` in its constructor and that ambient
   * value became the session's identity everywhere it matters: every hook input,
   * `CLAUDE_PROJECT_DIR`, `PermissionEnforcer`'s root, and the persisted record. Meanwhile the
   * subagent spawn contract has always declared `cwd` REQUIRED — and the in-process runner passed
   * none, because there was no option to pass it to. A session that cannot be told where it runs
   * silently runs wherever the process happens to be, which for a subagent is not its own workspace.
   *
   * A caller that genuinely means "this process's directory" passes `process.cwd()` where a reader
   * can see the decision.
   */
  cwd: string;
  /** Permission and hook configuration */
  permissions?: { allow: string[]; deny: string[]; ask?: string[] };
  /**
   * The permission rules BEFORE any preset contributed.
   *
   * Passed rather than inferred. `permissions` above already has the startup preset's patterns baked
   * in, so an enforcer that captured its own base from it on the first live `/preset` would keep the
   * FIRST preset's allowlist forever — the accumulation the replace rule exists to prevent, arriving
   * through the base instead of through the merge. Absent ⇒ no preset contributed and the two are
   * the same.
   */
  presetFreePermissions?: { allow: readonly string[]; deny: readonly string[] };
  hooks?: Record<string, unknown>;
  /** Initial permission mode */
  permissionMode?: TPermissionMode;
  /**
   * Background/subagent task permission policy. Resolved BEFORE the session-mode gate, so
   * `deny`/`preapproved`/`inherit-allowlist` override even a permissive `permissionMode`. Absent on a normal
   * interactive session (mode gate alone). Set by `createSubagentSession` from the spawn request.
   */
  permissionPolicy?: TBackgroundPermissionPolicy;
  /** The task's OWN allow/deny lists (what `preapproved` consults; distinct from `permissions`). */
  taskPermissions?: { allow?: readonly string[]; deny?: readonly string[] };
  /**
   * Injected "ask the user" port: forwarded into the agent config so model-invoked tools
   * (AskUserQuestion) can solicit a structured answer. Absent in headless/automation sessions.
   */
  ask?: IUserInteraction['ask'];
  /** Default trust level — used to derive permissionMode if not given */
  defaultTrustLevel?: 'safe' | 'moderate' | 'full';
  /** Active preset id selected at startup (runtime state). Defaults to 'default'. */
  activePresetId?: string;
  /**
   * Whether subagent dispatch is allowed for this session (runtime gate). Defaults to
   * true (current behavior). Only meaningful when the agent runtime was built at assembly.
   */
  enableParallelSubagents?: boolean;
  /**
   * The model every request of this session names. REQUIRED: the session is provider-neutral, so it
   * has no model of its own to fall back on, and a name chosen for one vendor would be sent to
   * another.
   */
  model: string;
  /** Provider idle timeout in milliseconds for each model call */
  providerTimeout?: number;
  /** Maximum number of agentic turns per run() call. Undefined = unlimited. */
  maxTurns?: number;
  /** Optional session store for persistence */
  sessionStore?: IInteractiveSessionStore;
  /** The owning interactive session's strict pre-effect save, when it owns this record. */
  checkpointHistory?: () => void;
  /** Override session ID (used when resuming a session to reuse the original ID) */
  sessionId?: string;
  /** Custom permission handler (overrides terminal-based prompts, used by Ink UI) */
  permissionHandler?: TPermissionHandler;
  /** The OS sandbox the shell tools run under, which may let a confined command skip the prompt. */
  commandSandbox?: ICommandSandboxApproval;
  /** Decides for `auto` mode. Without one the session refuses that mode. */
  permissionClassifier?: IPermissionClassifier;
  /**
   * What the person is told when `auto` is refused for want of a classifier, so the composer that
   * decided none can exist (for a managed provider, whose requests the classifier may not make)
   * says what makes one available.
   */
  autoModeRefusal?: string;
  /** Called when the user selects "allow for project" — persists the tool pattern to project settings. */
  onProjectAllowTool?: (toolName: string) => void;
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
  /**
   * Callback when a provider call of a run settles with its cost final, one per attempted call.
   * Observations can arrive out of round order; key them by call ID. A throwing callback never
   * affects the run.
   */
  onProviderCall?: (observation: TProviderCallObservation) => void;
  /** Callback when context is compacted */
  onCompact?: (summary: string) => void;
  /** Callback with structured compaction metadata */
  onCompactEvent?: (event: ICompactEvent) => void;
  /** Instructions to include in the compaction prompt (e.g. from project context files) */
  compactInstructions?: string;
  /**
   * Replaces the base instruction template of the compaction summarization prompt
   * (default: `DEFAULT_COMPACTION_PROMPT`, a domain-neutral template). Lets the consuming
   * layer own the compaction prompt wording entirely.
   */
  compactionBasePrompt?: string;
  /**
   * Concrete remediation wording for the core's hard-capacity notice, forwarded to the ConversationAgent
   * agent config as `IAgentConfig.contextCapacityHint`. The zero-dependency core emits a
   * product-neutral default; a surface tier that owns a real remediation command (e.g. a
   * `/compact` slash command) injects its own actionable hint here. Absent ⇒ the neutral
   * `DEFAULT_CONTEXT_CAPACITY_HINT` applies.
   */
  contextCapacityHint?: string;
  /** The host's context budget. It wins over the window the provider declares and survives model changes. */
  contextMaxTokens?: number;
  /** Auto-compact threshold as a 0-1 fraction. Set false to disable automatic compaction. */
  autoCompactThreshold?: TAutoCompactThreshold;
  /** Session logger — injected for pluggable session event logging. */
  sessionLogger?: ISessionLogger;
  /** Host-projected transcript path for hook compatibility; never inferred from a record store. */
  transcriptPath?: string;
  /**
   * The executors that run hook handlers. REQUIRED: the shell and HTTP executors drive a Node host,
   * so a platform-neutral session has no default for them. A Node composition root passes
   * `[new CommandExecutor(), new HttpExecutor()]` from `@robota-sdk/agent-core/node`, `[]` runs no
   * handler — a configured hook is then reported as having no executor, not silently skipped.
   */
  hookTypeExecutors: readonly IHookTypeExecutor[];
  /**
   * The owner of the hooks fired for this session without being awaited, which `shutdown()` waits
   * for. A host that fires hooks for the session itself, around its subagents for one, hands them to
   * the owner it gives here. Absent, the session makes one for its own.
   */
  backgroundHooks?: BackgroundHooks;
  /**
   * Where `~` and `$HOME` point for the permission gate's path checks. Absent, the home directory is
   * unknown: a bare `~` is still refused as a critical target, but a path written under it is not
   * expanded, so it cannot match a protected path.
   */
  homeDirectory?: string;
  /**
   * Where a path a shell command names really is, symlinks followed, or `undefined` when outside the
   * workspace (agent-core `TResolveInWorkspace`). Needs a filesystem, so a host supplies it; absent,
   * a command with a path operand is not judged read-only.
   */
  resolveInWorkspace?: TResolveInWorkspace;
  /**
   * The host's canonical spelling of a directory (symlinks followed), used to compare the session's
   * `cwd` with the one a saved snapshot, journal or approval names. Absent, the path is compared as
   * written.
   */
  canonicalizePath?: (path: string) => string;
  /** Name reported to the ConversationAgent agent config. Defaults to 'agent' if not provided. */
  agentName?: string;
  /**
   * Request structured output from the provider for this session: the agent config's
   * own shape (`json_schema` included), so a schema request reaches the provider intact.
   */
  responseFormat?: IResponseFormatConfig;
  /**
   * Reasoning-effort selection threaded to the ConversationAgent agent config and provider boundary.
   * When unset, Core preserves provider-default selection as `auto`.
   */
  effort?: TModelEffortSelection;
  /**
   * Sampling temperature and output cap, threaded to the agent config at CONSTRUCTION.
   *
   * The live `/preset` path has always applied both through `applyModelOptions`, and startup applied
   * neither — so one session held two answers for the same preset depending on WHEN it was chosen,
   * which is what `effort` once did. `maxOutputTokens` maps to the
   * agent's `maxTokens` channel, the same name `applyModelOptions` already writes.
   */
  temperature?: number;
  maxOutputTokens?: number;
}

/**
 * How the Session executes. A model-step provider may carry a journal port; a managed provider runs
 * the whole turn itself, so the journal is the only proof of what the turn did once the process is
 * gone and the Session cannot be built without one. The field keeps the name `provider`, so a
 * literal naming a managed provider and no journal port does not compile.
 */
export type TSessionExecution =
  | {
      /** Pre-constructed model-step provider. */
      provider: IAIProvider;
      /** Defaults to owned; a borrowed provider is closed by its external owner. */
      providerOwnership?: TProviderOwnership;
      /** When present, the Session retires a saved native position before it changes the prefix. */
      executionJournal?: ISessionJournalPort;
    }
  | {
      /** Pre-constructed managed provider. */
      provider: IManagedRunProvider;
      providerOwnership?: TProviderOwnership;
      executionJournal: ISessionJournalPort;
    };

/** Options for constructing a Session. */
export type ISessionOptions = ISessionCommonOptions & TSessionExecution;

/**
 * The per-TURN options a caller may attach to one `Session.run()`.
 *
 * Both are optional and independent, and both are absent on the dominant path, so they are spread
 * as a group rather than tested one at a time at each call site.
 */
export interface ISessionRunOptions {
  /** Awaited core model/tool and automatic-compaction journal for this turn. */
  executionJournal?: IExecutionJournal;
  /** Cancellation belongs to this submission and remains linked until execution settles. */
  signal?: AbortSignal;
  /**
   * A transient system-role block for THIS turn's provider request only. Never
   * written to the conversation store.
   */
  ephemeralSystemContext?: string;
  /**
   * Display attribution for the stored user message — who drove this turn.
   * Never an authorization input.
   */
  driverId?: string;
  /** Where this turn came from, stored beside `driverId` on the user message. Display only. */
  turnSource?: string;
  /** Run-scoped model tool directive; 'none' remains in force for this turn only. */
  toolChoice?: TToolChoice;
  /**
   * A message from another agent session started this turn. The reply to that session exists only
   * here, and the provider's hosted tools are withheld because no permission step can decide them;
   * every other call is decided by the session's ordinary permissions.
   */
  peerTurn?: boolean;
  /** Host-owned trusted trace context for this turn's provider calls (agent-core `IRunOptions`). */
  traceContext?: IRunTraceContext;
}
