/**
 * Background-task runtime SPI (runner/manager ports, handles, error class).
 *
 * The task DATA contracts (statuses, states, events, requests, results, log pages) moved
 * to `@robota-sdk/agent-interface/execution` (SSOT) — imported and re-exported
 * here for intra-package use; the package's PUBLIC index does not re-export them.
 */

// Sourced from the `agent-core` SSOT, not from `agent-interface/transport`'s
// pass-through re-export, which is deleted. Re-exported at the end of this file for the package's
// own barrel chain — a type this file genuinely consumes, not a second name for someone else's.
import type { TObserverFailureReporter } from './observer-delivery.js';
import type { IToolResult, TBackgroundPermissionPolicy } from '@robota-sdk/agent-core';
import type {
  IBackgroundTaskError,
  IBackgroundTaskInput,
  IBackgroundTaskListFilter,
  IBackgroundTaskLogCursor,
  IBackgroundTaskLogPage,
  IBackgroundTaskResult,
  IBackgroundTaskState,
  TBackgroundPrimitive,
  TBackgroundTaskErrorCategory,
  TBackgroundTaskKind,
  TBackgroundTaskEvent,
  TBackgroundTaskEventListener,
  TBackgroundTaskRequest,
} from '@robota-sdk/agent-interface/execution';

export type {
  TBackgroundTaskKind,
  TBackgroundTaskMode,
  TBackgroundTaskIsolation,
  TBackgroundTaskStatus,
  TBackgroundTaskTimeoutReason,
  TBackgroundTaskErrorCategory,
  TBackgroundPrimitive,
  IBackgroundTaskError,
  ISerializableProviderProfile,
  IBaseBackgroundTaskRequest,
  IAgentBackgroundTaskRequest,
  IProcessBackgroundTaskRequest,
  IScheduledBackgroundTaskRequest,
  IToolInvocationBackgroundTaskRequest,
  TBackgroundTaskRequest,
  IBackgroundTaskUsage,
  IBackgroundTaskResult,
  IBackgroundTaskState,
  IAgentBackgroundTaskState,
  IProcessBackgroundTaskState,
  IScheduledBackgroundTaskState,
  IToolInvocationBackgroundTaskState,
  TBackgroundTaskState,
  IBackgroundTaskSchedule,
  IBackgroundTaskInput,
  IBackgroundTaskLogCursor,
  IBackgroundTaskLogPage,
  IBackgroundTaskListFilter,
  TBackgroundTaskEvent,
  TBackgroundTaskEventListener,
} from '@robota-sdk/agent-interface/execution';

export class BackgroundTaskError extends Error implements IBackgroundTaskError {
  readonly category: TBackgroundTaskErrorCategory;
  readonly recoverable: boolean;

  constructor(category: TBackgroundTaskErrorCategory, message: string, recoverable = true) {
    super(message);
    this.name = 'BackgroundTaskError';
    this.category = category;
    this.recoverable = recoverable;
  }
}

export type TBackgroundTaskRunnerEvent =
  | { type: 'background_task_text_delta'; delta: string }
  | { type: 'background_task_tool_start'; toolName: string; firstArg?: string }
  | {
      type: 'background_task_tool_end';
      toolName: string;
      success: boolean;
      error?: string;
    }
  | {
      type: 'background_task_permission_request';
      requestId: string;
      toolName: string;
      toolArgs: Record<string, TBackgroundPrimitive>;
    }
  | { type: 'background_task_sleeping'; nextFireAt: string }
  | { type: 'background_task_waking'; instruction?: string };

interface IBaseBackgroundTaskStart {
  taskId: string;
  emit?: (event: TBackgroundTaskRunnerEvent) => void;
}

export type IBackgroundTaskStart<K extends TBackgroundTaskKind = TBackgroundTaskKind> =
  K extends TBackgroundTaskKind
    ? IBaseBackgroundTaskStart & { request: Extract<TBackgroundTaskRequest, { kind: K }> }
    : never;

/** A worktree kept for whoever asked for the task, in the fields the state of an agent task has for it. */
export interface IKeptTaskWorktree {
  readonly worktreePath: string;
  readonly branchName: string;
  readonly worktreeStatus: string;
  readonly worktreeNextAction: string;
  readonly worktreeBaseRevision?: string;
  readonly parentWorktreeStatus?: string;
}

interface IBaseBackgroundTaskHandle {
  readonly taskId: string;
  readonly pid?: number;
  readonly logPath?: string;
  readonly transcriptPath?: string;
  /** The transcript is sealed (see `ISubagentJobHandle.transcriptSealed`); the manager projects it into task state. */
  readonly transcriptSealed?: true;
  /** See `ISubagentJobHandle.released`; the manager names the kept worktree on a task that does not name it yet. */
  readonly released?: Promise<IKeptTaskWorktree | void>;
  cancel(reason?: string): Promise<void>;
  send?(input: IBackgroundTaskInput): Promise<void>;
  readLog?(cursor?: IBackgroundTaskLogCursor): Promise<IBackgroundTaskLogPage>;
  /** Non-destructive pause of a recurring schedule (croner `.pause()`, not `.stop()`). Present
   * only on runners that support it (the scheduled runner); a paused job does not fire until `resume()`. */
  pause?(): Promise<void>;
  /** Resume a paused schedule, re-arming the same job (same task id + cadence). */
  resume?(): Promise<void>;
  /** Re-arm the schedule in place from a patched cron expression / instruction (same task id). */
  editSchedule?(patch: IScheduleEditPatch): Promise<void>;
}

/**
 * Parameterized like {@link IBackgroundTaskStart} — a runner that declares kind `K` resolves
 * its handle's `result` to the `K`-specific member of `IBackgroundTaskResult`, so a caller that
 * starts a known-kind runner gets a correctly-narrowed result without a cast, and accessing a
 * cross-kind field on it is a compile error. The manager's dynamic dispatch (a heterogeneous
 * registry of runners looked up by kind at runtime) uses the default `K` and keeps the handle typed
 * to the full result union.
 */
export type IBackgroundTaskHandle<K extends TBackgroundTaskKind = TBackgroundTaskKind> =
  K extends TBackgroundTaskKind
    ? IBaseBackgroundTaskHandle & { result: Promise<IBackgroundTaskResult<K>> }
    : never;

export interface IPreparedBackgroundTaskHandle<K extends TBackgroundTaskKind> {
  readonly handle: IBackgroundTaskHandle<K>;
  /** Opens the gate synchronously; observable work is deferred until after this call. */
  activate(): 'active' | 'aborted';
  /** Closes the gate before cleanup, even when cleanup throws. */
  abort(): void;
}

/** An in-place schedule edit — any provided field replaces the current value; identity is kept. */
export interface IScheduleEditPatch {
  cronExpression?: string;
  agentInstruction?: string;
  command?: string;
  /** The list-view label summarizes the instruction, so an edit may refresh it too. */
  label?: string;
}

interface IKindedBackgroundTaskRunner<K extends TBackgroundTaskKind> {
  readonly kind: K;
  /** Optional scheduler calculation using the runner's own timezone and cron semantics. */
  nextScheduledFireOnOrAfter?(cronExpression: string, firstAllowedAt: Date): Date | null;
  /** Prepare without emitting or executing; only runners honoring the prepared-handle contract may offer this. */
  prepareRestore?(
    task: IBackgroundTaskStart<K>,
    options: {
      readonly paused: boolean;
      readonly canRun?: () => boolean;
      readonly onClaimLoss?: () => void;
    },
  ): IPreparedBackgroundTaskHandle<K>;
  /**
   * How the manager admits a spawned task of this runner's kind. `'queued'` (the
   * default when absent) enqueues and waits for a concurrency slot. `'already-running'` declares
   * that `start()` adopts work that is ALREADY running outside the manager (nothing to queue, no
   * manager-provisioned resource to bound) — `spawn` starts it directly, without a queue or a slot,
   * so `cancel()` always reaches the handle (`background-task-manager.ts`).
   */
  readonly admission?: 'queued' | 'already-running';
  start(task: IBackgroundTaskStart<K>): IBackgroundTaskHandle<K>;
}

/** A runner is paired with the request of its declared kind; the default is all supported kinds. */
export type IBackgroundTaskRunner<K extends TBackgroundTaskKind = TBackgroundTaskKind> =
  K extends TBackgroundTaskKind ? IKindedBackgroundTaskRunner<K> : never;

/**
 * The port a `tool-invocation` runner exposes so the wrapper (`agent-framework`)
 * can hand it an already-running tool call BEFORE `manager.spawn()` is called — the runner's
 * `start()` looks the token up in the registry `adopt()` populates. The runner owns this registry as
 * an INSTANCE, never a module singleton, so multiple manager instances (tests, multiple sessions in
 * one process) never share adoption state.
 */
export interface IToolInvocationAdopter {
  /**
   * Registers `work` under `token`. Returns a release function that withdraws the token — called by
   * the wrapper when `manager.spawn()` refuses the handoff (§ Fallback), so a refused token is never
   * left adopted forever.
   */
  adopt(
    token: string,
    work: { settled: Promise<IToolResult>; abort(reason: string): void },
  ): () => void;
}

export type TBackgroundTaskIdFactory = (request: TBackgroundTaskRequest) => string;

export interface IBackgroundTaskIdReservation {
  release(): void;
}

export interface IPreparedRestoredSchedules {
  /** Runs final synchronous checks with every timer still gated, then opens the batch. */
  activate(beforeOpen?: () => void): 'active' | 'aborted';
  /** Aborts preparation. Once activated, the manager's ordinary cancellation owns the tasks. */
  abort(): void;
}

export interface IBackgroundTaskManager {
  /**
   * Takes a task on. `timeoutMs` of an agent, process or scheduled request, and `idleTimeoutMs` and
   * `maxRuntimeMs` of an agent request, are a whole number of milliseconds from 1 to 2147483647, or 0
   * for no limit; any other value is rejected as invalid before the task exists. The limits of a
   * `tool-invocation` request are not checked: whoever made the call enforces its limit.
   */
  spawn(request: TBackgroundTaskRequest): Promise<IBackgroundTaskState>;
  wait(taskId: string): Promise<IBackgroundTaskResult>;
  /**
   * Resolves once the runner has let go of a started task (its handle's `released`) and the worktree
   * kept for it, if there is one, is on the task. That can be well after the task ended, or was
   * cancelled. It resolves at once for a task whose handle has no `released`, and one not started yet
   * has none. Never rejects for how the task ended.
   */
  whenReleased(taskId: string): Promise<void>;
  list(filter?: IBackgroundTaskListFilter): IBackgroundTaskState[];
  get(taskId: string): IBackgroundTaskState | undefined;
  /** Synchronously reserve restored IDs before any task starts; reject IDs already owned by this manager. */
  reserveTaskIds?(taskIds: readonly string[]): IBackgroundTaskIdReservation;
  prepareRestoredSchedules?(
    tasks: readonly IBackgroundTaskState<'scheduled'>[],
    reservation: IBackgroundTaskIdReservation,
    ownership?: { canRun(): boolean; onLoss(): void },
  ): IPreparedRestoredSchedules;
  /** Available on the built-in manager; custom manager ports may omit it. */
  nextScheduledFireOnOrAfter?(cronExpression: string, firstAllowedAt: Date): Date | null;
  cancel(taskId: string, reason?: string): Promise<void>;
  close(taskId: string): Promise<void>;
  // Non-destructive schedule lifecycle (scheduled tasks only).
  pauseScheduledTask(taskId: string): Promise<void>;
  resumeScheduledTask(taskId: string): Promise<void>;
  editScheduledTask(taskId: string, patch: IScheduleEditPatch): Promise<void>;
  shutdown(reason?: string): Promise<void>;
  send(taskId: string, input: IBackgroundTaskInput): Promise<void>;
  readLog(taskId: string, cursor?: IBackgroundTaskLogCursor): Promise<IBackgroundTaskLogPage>;
  subscribe(listener: TBackgroundTaskEventListener): () => void;
}

export interface IBackgroundTaskManagerOptions {
  runners: IBackgroundTaskRunner[];
  maxConcurrent?: number;
  maxDepth?: number;
  now?: () => string;
  idFactory?: TBackgroundTaskIdFactory;
  eventSink?: TBackgroundTaskEventListener;
  /**
   * Receives every observer (eventSink/listener) failure. Defaults to a `console.warn`
   * line; a Node host passes `reportObserverFailureAsProcessWarning` from
   * `@robota-sdk/agent-executor/node` to surface it as a process warning. Never invoked from inside the failing observer's own
   * delivery, never allowed to be silent.
   */
  onObserverFailure?: TObserverFailureReporter<TBackgroundTaskEvent>;
  /** Host-selected warning identity used when no custom reporter is supplied. */
  observerFailureWarningCode?: string;
  /**
   * Milliseconds an agent task may go without activity, from 1 to 2147483647; 0 is no limit, and the
   * manager is not made with any other value. A request's own limit comes first. Default: 240000.
   */
  agentIdleTimeoutMs?: number;
  /**
   * Milliseconds an agent task may run in all, by the same rule as `agentIdleTimeoutMs`. A request's own
   * limit comes first. Default: 0, no limit.
   */
  agentMaxRuntimeMs?: number;
  agentOutputLimitBytes?: number;
  agentMaxTextDeltas?: number;
  repetitionWindow?: number;
  repetitionThreshold?: number;
}

export type { TBackgroundPermissionPolicy };
