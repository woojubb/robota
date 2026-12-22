import type { TUniversalMessagePart } from '@robota-sdk/agent-core';
/**
 * Session event-map contracts — the permission/ask/prompt vocabulary, the goal and plan-artifact
 * persisted shapes, and {@link IInteractiveSessionEvents} itself.
 *
 * Split out of `session-contracts.ts` (a leaf extraction): several of
 * these types (`IGoalState`, `IInteractiveSessionEvents`, `TInteractiveEventName`,
 * `TPermissionResultValue`, `IPlanArtifact`) are consumed by `session-capability-contracts.ts` and
 * `event-contracts.ts`, which `session-contracts.ts` itself imports from — declaring them there
 * created an import cycle. This file imports only "downward" (driver/turn/event contracts and
 * package-external types), never back from `session-contracts.ts` or
 * `session-capability-contracts.ts`.
 */

import type { ICompactEvent } from './compact-contracts';
import type { ISessionRenamedEvent, IUiIntentEvent, TDriverId } from './driver-contracts.js';
import type { IMemoryEvent, ISkillActivationEvent } from './event-contracts.js';
import type { ISessionSwitchedEvent } from './session-summary-contracts.js';
import type { IExecutionResult, TTurnSource } from './turn-contracts.js';
import type {
  IActionRequest,
  IContextWindowState,
  IExecutionCapabilities,
  TModelEffortSelection,
  TPermissionMode,
  TToolArgs,
} from '@robota-sdk/agent-core';
import type { IExecutionWorkspaceEvent } from '../execution/index';
import type { TBackgroundTaskEvent } from '../execution/index';
import type { TBackgroundJobGroupEvent } from '../execution/index';

/** Permission handler result — SDK-owned type (mirrors agent-session TPermissionResult).
 *  true = allow, false = deny, 'allow-session' = allow and remember for this session,
 *  'allow-project' = allow and persist to the project's local settings (location owned by the consuming layer). */
export type TPermissionResultValue = boolean | 'allow-session' | 'allow-project';

/** A single diff line for Edit tool display. */
export interface IDiffLine {
  type: 'add' | 'remove' | 'context' | 'hunk';
  text: string;
  lineNumber: number;
}

/** Tool execution state visible to clients. */
export interface IToolState {
  toolName: string;
  firstArg: string;
  isRunning: boolean;
  result?: 'success' | 'error' | 'denied';
  diffLines?: IDiffLine[];
  diffFile?: string;
  toolResultData?: string;
  toolResultParts?: TUniversalMessagePart[];
  executionId?: string;
  /**
   * A workspace-relative display form of the tool's path argument (Edit/Write/Read), computed
   * server-side (the server knows the session's cwd). Additive — `firstArg` is unchanged so the TUI's
   * existing rendering never has to compute this itself.
   */
  displayPath?: string;
  /** The `/command` this call projects, when it is a model-command-projection tool (e.g. "agent"). */
  commandName?: string;
  /** True for an internal signal tool (e.g. the goal-status tool) — surfaces should not show it as a call. */
  internal?: boolean;
  /**
   * A finished model call's result has a view its source declared (an MCP app) that a surface able
   * to host one may read with `readToolAppView(viewId)`. A reference only: the document never
   * rides the event to every surface. Carried by the live `tool_end` alone — not by a replay or the
   * persisted history — so a surface without a frame, and every surface after a reload, shows the
   * text result.
   */
  appView?: IToolAppViewRef;
}

/** Names the view a finished call has; the document itself is read on demand. */
export interface IToolAppViewRef {
  /** Names the kept view; minted by the session, so it is unique even when tool-call ids repeat. */
  readonly viewId: string;
  readonly sourceId: string;
  /** The `ui://` resource the source declared for the call. */
  readonly resourceUri: string;
}

/**
 * History replay: one piece of a REPLAYED transcript — a reload, reconnect or session
 * resume has no live stream to rebuild tool rows from, only stored history. The server projects that
 * history into a chronological sequence of these (text runs and finished tool calls, in the order
 * they happened), so a client renders the same shapes a live stream would have produced instead of
 * text-only bubbles. A `'tool'` segment carries the SAME {@link IToolState} shape `tool_end` carries —
 * diff included, capped the same way — always with `isRunning: false` (a replay never shows a call as
 * still running; see the projector's own doc comment for why). `'text'` never carries an empty string:
 * the projector omits a segment rather than emit one with nothing to show.
 */
export type IHistoryDisplaySegment =
  | { type: 'text'; role: 'user' | 'assistant'; content: string }
  | { type: 'tool'; tool: IToolState };

/**
 * Permission handler delegate — clients provide their own UI. `options.signal` is the caller's own
 * cancellation: aborting it withdraws the prompt, which settles denied.
 */
export type TInteractivePermissionHandler = (
  toolName: string,
  toolArgs: TToolArgs,
  options?: { signal?: AbortSignal },
) => Promise<TPermissionResultValue>;

/**
 * Transport-neutral permission/ask.
 *
 * The session emits a pending-prompt event and awaits a `resolve*(id)` reply instead of invoking a
 * single injected callback, so ANY attached surface (local TUI, a WS/WebRTC driver, a web UI) can
 * render + answer the SAME prompt. `id` correlates the emit with its resolve; the session parks the
 * awaiting promise and the first `resolvePermission`/`resolveAsk(id, …)` settles it (later resolves for
 * a settled id are no-ops). `prompt_resolved` lets a co-driving second surface dismiss a prompt the
 * first already answered.
 */

/**
 * Which background agent raised a permission request, when one did — display-only,
 * the same way `requesterDriverId` is. A closed union of one variant today; a future non-agent
 * asker (a schedule, say) adds a member rather than widening this one's meaning.
 */
export interface IBackgroundAgentPermissionRequester {
  readonly kind: 'background-agent';
  /** The agent type shown to the person, e.g. "general-purpose". */
  readonly label: string;
  /** The background task id — correlates with the Agents panel entry. */
  readonly taskId: string;
}

/** Who is asking, when the answer did not come from the person's own turn. */
export type TPermissionRequester = IBackgroundAgentPermissionRequester;

/** A tool call awaiting a permission decision. Serializable — crosses the transport boundary unchanged. */
export interface IPermissionRequestEvent {
  id: string;
  toolName: string;
  toolArgs: TToolArgs;
  /** Whether this session can durably persist a project-scoped approval. */
  canPersistProjectPermission?: boolean;
  /**
   * The driver active when this prompt was raised: the turn's driver, or the driver a direct call
   * was made for. Shown to people, and matched by a surface that answers only its own prompts;
   * never an authorization check.
   */
  requesterDriverId?: TDriverId;
  /** A background agent's own request, forwarded to the person (display-only). */
  requester?: TPermissionRequester;
  /**
   * For an Edit/Write request, the same server-built diff the finished call would carry —
   * built from the SAME diff builder `interactive-session-streaming.ts` uses at `tool_end`, so a
   * surface renders "Edit <path>" with its diff instead of the raw tool arguments.
   */
  diffLines?: IDiffLine[];
  /** Workspace-relative path the diff (or the request) concerns, paired with `diffLines`. */
  diffFile?: string;
  /** A Shell request's working directory, present only when it differs from the workspace. */
  cwd?: string;
  /**
   * The id of the tool call this request concerns: the same `executionId` the call's `tool_start`
   * and `tool_end` carry, so a surface can hold one row from the request to the call's end. Present
   * whenever this session reports that call (its own, or an in-process background agent's); absent
   * when it does not (a child-process agent's forwarded request).
   */
  executionId?: string;
}

/** An "ask the user" request (command- or tool-issued) awaiting an answer. Serializable. */
export interface IAskRequestEvent {
  id: string;
  request: IActionRequest;
  /**
   * The driver active when this prompt was raised: the turn's driver, or the driver a direct call
   * was made for. Shown to people, and matched by a surface that answers only its own prompts;
   * never an authorization check.
   */
  requesterDriverId?: TDriverId;
}

/** A pending prompt (permission or ask) that has been settled — attached surfaces dismiss it. */
export interface IPromptResolvedEvent {
  id: string;
  /** The driver who answered the prompt (server-assigned; display-only). */
  answererDriverId?: TDriverId;
}

/** Emitted when a context file is found stale and re-read before a turn. */
export interface IContextFileRefreshedEvent {
  filePath: string; // Authority-scoped project-root-relative path, never an ambient host path.
}
/** A checkpoint/branch lifecycle transition a surface renders. */
type TCheckpointEventKind = `checkpoint_${'created' | 'restored' | 'rolled_back'}`;
type TBranchEventKind = `branch_${'forked' | 'switched'}`;
export interface IBranchEvent {
  kind: TCheckpointEventKind | TBranchEventKind;
  /** The checkpoint id the transition concerns. */
  checkpointId: string;
  /** The branch the checkpoint belongs to (or was switched/forked to). */
  branchId: string;
}

/**
 * The persisted active-branch pointer — added to the resumable session record (beside
 * `goal`) so a branch survives `--resume`. Pure data. The branch TREE persists in the agent-framework
 * checkpoint manifest; a resume whose pointer references a `branchId`/`checkpointId` absent from that
 * manifest store must degrade gracefully (fall back to the linear HEAD), not crash.
 *
 * `checkpointId` is `null` when the head was cleared on purpose — a rollback through the session's
 * first checkpoint — so the next turn starts a fresh root line; without a pointer at all a resumed
 * session continues from its latest checkpoint.
 */
export interface IActiveBranchPointer {
  branchId: string;
  checkpointId: string | null;
}

/** Events emitted by InteractiveSession. */
export interface IInteractiveSessionEvents {
  text_delta: (delta: string) => void;
  tool_start: (state: IToolState) => void;
  tool_end: (state: IToolState) => void;
  thinking: (isThinking: boolean) => void;
  /**
   * Reasoning text a provider streamed for the running turn. It is not part of the reply, and a
   * provider that sends none never raises it.
   */
  thinking_delta: (delta: string) => void;
  complete: (result: IExecutionResult) => void;
  error: (error: Error) => void;
  context_update: (state: IContextWindowState) => void;
  compact: (event: ICompactEvent) => void;
  interrupted: (result: IExecutionResult) => void;
  skill_activation: (event: ISkillActivationEvent) => void;
  background_task_event: (event: TBackgroundTaskEvent) => void;
  background_job_group_event: (event: TBackgroundJobGroupEvent) => void;
  execution_workspace_event: (event: IExecutionWorkspaceEvent) => void;
  user_message: (content: string) => void;
  /** Emitted at the start of each turn with its origin (human prompt vs agent-wakeup). */
  turn_source: (source: TTurnSource) => void;
  /** Emitted when a context file (AGENTS.md or CLAUDE.md) is refreshed due to staleness. */
  context_file_refreshed: (event: IContextFileRefreshedEvent) => void;
  /** Emitted for every automatic-memory pipeline event (capture, approval, retrieval). */
  memory_event: (event: IMemoryEvent) => void;
  /** Emitted on every autonomous goal lifecycle transition (start, per-iteration, stop). */
  goal_event: (event: IGoalEvent) => void;
  /** Emitted on every plan-mode lifecycle transition (created, approved, reverted). */
  plan_event: (event: IPlanApprovalEvent) => void;
  /** Emitted after every persisted checkpoint/branch transition. */
  branch_event: (event: IBranchEvent) => void;
  /** A tool call awaits a permission decision; answer via `resolvePermission(id, …)`. */
  permission_request: (event: IPermissionRequestEvent) => void;
  /** An "ask the user" request awaits an answer; answer via `resolveAsk(id, …)`. */
  ask_request: (event: IAskRequestEvent) => void;
  /** A pending prompt was settled (by any surface); attached surfaces dismiss it. */
  prompt_resolved: (event: IPromptResolvedEvent) => void;
  /** A command-issued UI intent — the requesting surface renders it (fire-and-forget). */
  ui_intent: (event: IUiIntentEvent) => void;
  /** The session was renamed host-side — all surfaces update their titles. */
  session_renamed: (event: ISessionRenamedEvent) => void;
  /** The conversation history was cleared host-side — all surfaces refresh transcripts. */
  history_cleared: () => void;
  /** Text in the conversation was redacted in place — all surfaces re-read their transcripts. */
  history_rewritten: () => void;
  /** The host made another session current — all surfaces re-read transcript and status. */
  session_switched: (event: ISessionSwitchedEvent) => void;
  /** The mode, model, effort, goal or name changed; every surface shows the new status. */
  status_changed: (status: ISessionStatusSnapshot) => void;
}

/**
 * What every client shows beside the conversation: which session, which model, and the settings in
 * effect. One read, so a terminal, desktop or browser client renders the same status from the same
 * source instead of reaching into the session for each part.
 *
 * Declared here rather than beside `ISessionStatusRead` because `status_changed` carries it, and
 * `session-capability-contracts.ts` imports from this file.
 */
export interface ISessionStatusSnapshot {
  readonly sessionId: string;
  readonly sessionName?: string;
  readonly model: string;
  readonly permissionMode: TPermissionMode;
  readonly effort: TModelEffortSelection;
  readonly context: IContextWindowState;
  /** The goal being pursued (`/goal`), or null; a client shows its progress beside the composer. */
  readonly goal: IGoalState | null;
  /**
   * What the session's provider lets the host do. A client reads it to offer only what the session
   * can honor, and it follows a provider swap because it is read from the live provider.
   */
  readonly capabilities: IExecutionCapabilities;
  /**
   * True while `model` is a placeholder because no provider is configured yet — a
   * served runtime's first run. A client shows a setup screen instead of a composer. Absent (never
   * `false`) once a provider is configured.
   */
  readonly setupRequired?: boolean;
  /**
   * The folder this session works in; absent when the host cannot say. A client shows `name` in its
   * title bar and `document.title`, and resolves a dropped or picked file's real
   * filesystem path against `workspace.path` to decide whether the file is inside the
   * workspace and, if so, what `@`-reference path names it.
   */
  readonly workspace?: { readonly name: string; readonly path: string };
}

/**
 * One model a client may switch to: a plain id/label pair, never an internal catalog
 * shape — the GUI shows `label` and sends `id` back verbatim as `/model <id>`.
 */
export interface IModelCatalogEntry {
  readonly id: string;
  readonly label: string;
  /** Absent means a plain, current model; a picker shows the tag next to the label. */
  readonly lifecycle?: 'preview' | 'deprecated';
}

/**
 * The models available under one configured provider profile, labeled for display. One
 * group per profile — never per provider type — so two profiles on the same provider (for example
 * two Anthropic accounts) are not merged into one ambiguous list.
 */
export interface IModelListGroup {
  readonly profileName: string;
  readonly providerLabel: string;
  readonly models: readonly IModelCatalogEntry[];
}

/**
 * Every model a client may switch to, grouped by the provider profile that offers it.
 * The current profile's group is first; `currentModel` marks the selection within it. Built only
 * from CONFIGURED profiles, so nothing offered here can fail to run for lacking a profile.
 */
export interface IModelListSnapshot {
  readonly groups: readonly IModelListGroup[];
  /** Absent only when no provider profile is configured at all. */
  readonly currentProfile?: string;
  readonly currentModel: string;
}

export type TInteractiveEventName = keyof IInteractiveSessionEvents;

/**
 * Lifecycle status of an autonomous goal.
 * `active` while the agent is pursuing it; terminal otherwise.
 */
export type TGoalStatus = 'active' | 'satisfied' | 'stopped';

/**
 * Why an autonomous goal stopped. `satisfied` = the agent signalled completion and every
 * requirement of the goal held;
 * `max-iterations` = the turn budget was exhausted; `cancelled` = the user stopped it;
 * `no-progress` = consecutive idle turns detected a stall (convergence guard).
 */
export type TGoalStopReason = 'satisfied' | 'max-iterations' | 'cancelled' | 'no-progress';

/** What a check ran on: a commit and the content of the working tree, untracked files included. */
export interface IGoalSource {
  commit: string;
  /** The tree the working directory would commit as. */
  tree: string;
  /** Whether the working tree is exactly the commit's, so the commit alone is what was checked. */
  committed: boolean;
  /** Absent on a detached commit. */
  branch?: string;
}

/** One check command the host ran, as the process ended and not as anyone described it. */
export interface IGoalCheckResult {
  command: string;
  /** Null when the command did not end by itself: it timed out, was killed or never started. */
  exitCode: number | null;
  durationMs: number;
  /** The end of what the command printed, or why it has no exit code. */
  output: string;
}

/** One host-run verification of a goal the agent reported satisfied. */
export interface IGoalVerification {
  /** The iteration whose report asked for it. */
  iteration: number;
  passed: boolean;
  /** Why it did not pass although no check failed: what is wrong with the source itself. */
  problem?: string;
  /** Absent when the workspace is not a git repository. */
  source?: IGoalSource;
  /** In the order given; the first failure ends the run, so a check after it is not listed. */
  checks: IGoalCheckResult[];
}

/** What the person assigning a goal requires before it may end `satisfied`. */
export interface IGoalRequirements {
  /** Commands the host runs in the workspace, each of which must exit 0. */
  checks: string[];
  /** The checked source must also be committed since the goal started, on the branch it started on. */
  commit?: true;
}

/** One recorded iteration of goal pursuit. */
export interface IGoalProgressEntry {
  iteration: number;
  signal: 'continue' | 'satisfied';
  reason: string;
}

/**
 * Persisted state of an autonomous objective-pursuit loop. Stored in the session
 * record so an in-flight goal survives `--resume`.
 */
export interface IGoalState {
  id: string;
  objective: string;
  status: TGoalStatus;
  stopReason?: TGoalStopReason;
  iterations: number;
  maxIterations: number;
  startedAt: string;
  /** When it stopped being pursued; absent while it is active. */
  endedAt?: string;
  progress: IGoalProgressEntry[];
  /** Absent when the agent's own report decides. */
  requirements?: IGoalRequirements;
  /** The source the goal started from; recorded for a goal with requirements in a git repository. */
  startedFrom?: IGoalSource;
  /**
   * The git settings when the goal started: by the path of each repository, '' for the workspace's own
   * and others inside it, a digest of each setting's value. The host runs its own git there only while
   * they hold. Recorded for a goal with requirements.
   */
  startedSettings?: Record<string, Record<string, string>>;
  /** The latest verification of a goal with requirements. */
  verification?: IGoalVerification;
}

/** Observability event for the goal loop. */
export interface IGoalEvent {
  type: 'goal_started' | 'goal_progress' | 'goal_stopped';
  goal: IGoalState;
}

/** Execution status of one plan step. */
export type TPlanStepStatus = 'pending' | 'in-progress' | 'done';

/** One reviewable step in a plan artifact. */
export interface IPlanStep {
  /** Stable id within the plan. */
  id: string;
  /** Human-readable description of the step. */
  description: string;
  /** Step status as the plan is executed. */
  status: TPlanStepStatus;
}

/**
 * Lifecycle phase of a plan artifact. `planning` = drafted in `plan` mode (read-only
 * tools); `awaiting-approval` = presented for review; `executing` = approved, edits unblocked per
 * `acceptEdits` (shell still per-call confirmed); `completed` = finished (mode reverts to `plan`).
 */
export type TPlanPhase = 'planning' | 'awaiting-approval' | 'executing' | 'completed';

/**
 * A reviewable plan/todo artifact produced during plan mode. Persisted in the
 * session record beside {@link IGoalState} so an in-flight plan survives resume. Pure data — the
 * mutation block stays the existing `plan` permission mode (no artifact-carried enforcement).
 */
export interface IPlanArtifact {
  id: string;
  /** The objective the plan addresses. */
  objective: string;
  /** The ordered plan steps. */
  steps: IPlanStep[];
  /** Current lifecycle phase. */
  phase: TPlanPhase;
  createdAt: string;
  /** Set when the plan was approved (phase → `executing`). */
  approvedAt?: string;
}

/**
 * Plan-mode lifecycle event: emitted as a plan artifact is created, approved
 * (mode flips `plan → acceptEdits`), or reverted (`→ plan`). Carries the artifact snapshot,
 * mirroring how {@link IGoalEvent} carries the goal state. The event only OBSERVES the phase
 * transition — the mutation gate stays the existing `plan` permission mode.
 *
 * Declared here rather than in `event-contracts.ts` because it carries {@link IPlanArtifact},
 * declared in this file. `event-contracts.ts` does not re-export it: this file imports from that
 * one, so a re-export would create an import cycle. The session entry exports it from here.
 */
export interface IPlanApprovalEvent {
  type: 'plan_created' | 'plan_approved' | 'plan_reverted';
  plan: IPlanArtifact;
}
