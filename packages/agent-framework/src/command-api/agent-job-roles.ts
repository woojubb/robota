/**
 * The `IAgentJobHostContext` role ports.
 *
 * See `session-roles.ts` for why this is a separate file.
 */

import type {
  IBackgroundJobGroupCreateRequest,
  IBackgroundJobGroupState,
} from '../background-tasks/index.js';
import type { IScheduleEditPatch } from '@robota-sdk/agent-executor';
import type {
  IBackgroundTaskLogCursor,
  IBackgroundTaskLogPage,
  IBackgroundTaskState,
  ISubagentJobState,
  TBackgroundTaskIsolation,
} from '@robota-sdk/agent-interface/execution';
import type {
  ISessionBackgroundGroups,
  ISessionBackgroundTasks,
  ISessionCommands,
  ISessionLoopState,
} from '@robota-sdk/agent-interface/session';

/** Starting, steering and ending subagent jobs. */
export interface IAgentJobDispatch extends Partial<Pick<ISessionCommands, 'listModels'>> {
  /**
   * The agent switcher's roster — `definedIn` is a plain-words location (a discovered
   * file's path, or "Built-in") a person picking an agent can read.
   */
  listAgentDefinitions(): Array<{ name: string; description: string; definedIn: string }>;
  /**
   * The agent type `/agent <name>` (no prompt) currently selects — the agent switcher
   * shows it checked. Never throws; a host without the agent runtime just has the fallback default.
   */
  getDefaultAgentType(): string;
  /**
   * `/agent <name>` (bare, no prompt) sets this — the agent type used as the default
   * `agentType` whenever one is not otherwise named. Throws if the agent runtime is unavailable.
   */
  setDefaultAgentType(agentType: string): void;
  listAgentJobs(): ISubagentJobState[];
  spawnAgentJob(input: {
    agentType: string;
    label: string;
    mode: 'foreground' | 'background';
    prompt: string;
    model?: string;
    isolation?: TBackgroundTaskIsolation;
    /** The forked session record the job restores before its first turn (id only). */
    resumeSessionId?: string;
  }): Promise<ISubagentJobState>;
  sendAgentJob(taskId: string, prompt: string): Promise<void>;
  cancelAgentJob(taskId: string, reason?: string): Promise<void>;
  closeAgentJob(taskId: string): Promise<void>;
}

/**
 * Inspect group and task snapshots when the host keeps a directory. Dispatch-only
 * hosts still support launching and collecting a group without keeping history.
 */
export interface IAgentJobGroups
  extends
    Partial<Pick<ISessionBackgroundGroups, 'listBackgroundJobGroups'>>,
    Partial<Pick<ISessionBackgroundTasks, 'getBackgroundTask'>> {
  createBackgroundJobGroup(
    input: Omit<IBackgroundJobGroupCreateRequest, 'parentSessionId'>,
  ): IBackgroundJobGroupState;
  waitBackgroundJobGroup(groupId: string): Promise<IBackgroundJobGroupState>;
}

/** Cron-driven wakes and their lifecycle. */
export interface IAgentJobSchedules {
  /** Optional for hosts without a persisted interactive session. */
  createSelfPacedLoop?(
    instruction: string,
    options?: { useDefaultPrompt?: boolean },
  ): Promise<ISessionLoopState>;
  listSelfPacedLoops?(): readonly ISessionLoopState[];
  stopSelfPacedLoop?(loopId: string, reason?: string): Promise<void>;
  /**
   * Schedule a recurring/one-shot agent wake. On each cron fire the agent loop
   * re-enters with `agentInstruction`. `cronExpression` may be a standard cron
   * string or an ISO timestamp (one-shot).
   */
  spawnScheduledWake(input: {
    label: string;
    cronExpression: string;
    agentInstruction: string;
    /** Session-loop identity marker; kept apart from the editable display label. */
    sessionLoop?: boolean;
    /** Stable loop id carried in persisted task metadata across runtime task-id remapping. */
    sessionLoopId?: string;
    /** Re-resolve the product-owned default prompt before each fixed-loop iteration. */
    sessionLoopDefaultPrompt?: boolean;
    /** Earliest instant at which the first scheduled loop wake may enter the session. */
    sessionLoopFirstAllowedAt?: string;
    /** Absolute expiry for a session loop; persisted with its stable identity. */
    sessionLoopExpiresAt?: string;
  }): Promise<IBackgroundTaskState>;
  /** List the caller's scheduled tasks (each carries cadence, `nextFireAt`, and status). */
  listSchedules(): IBackgroundTaskState[];
  /** Non-destructively pause a scheduled task — it stops firing until `resumeSchedule`. */
  pauseSchedule(taskId: string): Promise<void>;
  /** Resume a paused scheduled task, re-armed with the same identity. */
  resumeSchedule(taskId: string): Promise<void>;
  /** Edit a scheduled task's cron / instruction in place (same task id). */
  editSchedule(taskId: string, patch: IScheduleEditPatch): Promise<void>;
}

/** The shell tool whose gate decides a model-requested monitor's command. */
export const MONITOR_SHELL_TOOL = 'Shell';

/** A model-requested monitor whose command the shell tool's gate refused; nothing was started. */
export class MonitorCommandRefusedError extends Error {
  readonly code = 'MONITOR_COMMAND_REFUSED';

  constructor() {
    super(
      'The session’s shell permission rules refused this command, so no monitor was started. ' +
        'Ask the user to run it or to allow it.',
    );
    this.name = 'MonitorCommandRefusedError';
  }
}

/** Output-driven wakes. */
export interface IAgentJobMonitors {
  /**
   * Monitor a process's output and wake the agent with `agentInstruction` when a
   * line matches `matchPattern`. When the model asked for it, the command is first
   * decided by the shell tool's gate; a refusal rejects with {@link MonitorCommandRefusedError}.
   */
  spawnMonitorWake(input: {
    label: string;
    command: string;
    matchPattern: string;
    agentInstruction: string;
  }): Promise<IBackgroundTaskState>;
}

/** Reading a job's output. */
export interface IAgentJobLogs {
  readBackgroundTaskLog(
    taskId: string,
    cursor?: IBackgroundTaskLogCursor,
  ): Promise<IBackgroundTaskLogPage>;
}

/** Aggregate of the five role interfaces above, kept source-compatible. Declare a role port instead of this. */
export interface IAgentJobHostContext
  extends
    IAgentJobDispatch,
    IAgentJobGroups,
    IAgentJobSchedules,
    IAgentJobMonitors,
    IAgentJobLogs {}
