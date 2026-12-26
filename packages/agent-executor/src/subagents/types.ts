import type {
  IBackgroundTaskManager,
  IKeptTaskWorktree,
  IBackgroundTaskLogCursor,
  IBackgroundTaskLogPage,
  IBackgroundTaskRunner,
  TBackgroundTaskEvent,
  TBackgroundTaskRequest,
  TBackgroundTaskRunnerEvent,
  TObserverFailureReporter,
} from '../background-tasks/index.js';
import type {
  ISubagentJobResult,
  ISubagentJobState,
  ISubagentSpawnRequest,
  TSubagentJobMode,
  TSubagentJobStatus,
} from '@robota-sdk/agent-interface/execution';

/**
 * Imported and re-exported here for INTRA-PACKAGE use only. The owner is
 * `agent-interface/execution`; this package's PUBLIC index does not re-export them, because a
 * pass-through re-export of another package's symbols is banned. Consumers import from the owner.
 */
export type {
  ISubagentJobResult,
  ISubagentJobState,
  ISubagentSpawnRequest,
  TSubagentJobMode,
  TSubagentJobStatus,
};

export interface ISubagentJobStart {
  taskId: string;
  request: ISubagentSpawnRequest;
  /**
   * The worktree a runner PREPARED for this job, when it isolated one. Runner-produced, so
   * it lives on the envelope rather than on the request, which models what the caller asked for — the
   * worktree does not exist at the moment a request is built. The execution root is read through
   * {@link subagentExecutionRoot}, the single answer to "which directory does this run in".
   *
   * `branch` is carried deliberately even though nothing in this repository reads it. It is a real
   * fact about an isolated run — which branch the subagent's work is on — and this is a library:
   * contracts exist for consumers that are not in this tree, so finding no reader here does not
   * show that it is unused. It is not on the REQUEST because a caller cannot know it.
   */
  worktree?: { readonly path: string; readonly branch?: string };
  emit?: (event: TBackgroundTaskRunnerEvent) => void;
}

export interface ISubagentJobHandle {
  readonly taskId: string;
  readonly pid?: number;
  readonly logPath?: string;
  readonly transcriptPath?: string;
  /**
   * The transcript at `transcriptPath` is sealed: its bytes are ciphertext to any reader without the
   * keys, so a path handed to a hook or shown to the model reaches no content. The background-task
   * manager projects it into the task's state (`transcriptSealed`).
   */
  readonly transcriptSealed?: true;
  result: Promise<ISubagentJobResult>;
  /**
   * Settles once nothing of the job is left: its process is gone, and everything the runner held for
   * it (the lease of its record, its watches of the parent's sandbox and sealing key) or made for it (a
   * worktree without changes) is let go. It settles after `result`, which a job can give while its
   * process is still leaving, and never rejects. Optional: a runner that holds nothing past `result`
   * leaves it out.
   *
   * It carries the worktree that is kept for the job, if there is one. A job that failed or was
   * cancelled has no result to name it, and a change made after the answer is in no result either.
   */
  readonly released?: Promise<IKeptTaskWorktree | void>;
  cancel(reason?: string): Promise<void>;
  /**
   * Hands the job a follow-up prompt, to run as its next turn after the one in flight. The job ends
   * only once every turn it accepted has run, and a prompt it cannot take — it has ended, or is
   * ending — is refused with a rejection, never dropped. Required: the `send` control is offered for
   * every running agent, so a runner without it would offer a control that always refuses.
   */
  send(prompt: string): Promise<void>;
  readLog?(cursor?: IBackgroundTaskLogCursor): Promise<IBackgroundTaskLogPage>;
}

export interface ISubagentRunner {
  /**
   * Refuses, before anything is made for it (such as a worktree), a job this runner's {@link start}
   * would refuse, so a refusal leaves nothing behind. It changes nothing, so a job that fails between
   * it and `start` can be run again; `start` still makes every check that must hold when it runs. A
   * runner that wraps another calls this first. Optional: a runner without one checks in `start`.
   */
  preflight?(job: ISubagentJobStart): void;
  /**
   * Starts a job. It throws only when nothing of the job is left running: one refused once its process
   * exists is a handle whose `result` rejects, since only a handle can say when that process is gone.
   * The same holds for one that leaves a worktree to keep, which only a handle's `released` can name.
   */
  start(job: ISubagentJobStart): ISubagentJobHandle;
}

export interface ISubagentManager {
  spawn(request: ISubagentSpawnRequest): Promise<ISubagentJobState>;
  wait(taskId: string): Promise<ISubagentJobResult>;
  list(): ISubagentJobState[];
  get(taskId: string): ISubagentJobState | undefined;
  cancel(taskId: string, reason?: string): Promise<void>;
  close(taskId: string): Promise<void>;
  send(taskId: string, prompt: string): Promise<void>;
  shutdown(reason?: string): Promise<void>;
}

export interface ISubagentManagerOptions {
  runner?: ISubagentRunner;
  backgroundTaskManager?: IBackgroundTaskManager;
  backgroundTaskRunners?: IBackgroundTaskRunner[];
  /** Host-selected warning identity for the owned background task manager. */
  observerFailureWarningCode?: string;
  /** Receives every lifecycle-observer failure of the owned background task manager. */
  onObserverFailure?: TObserverFailureReporter<TBackgroundTaskEvent>;
  maxConcurrent?: number;
  maxDepth?: number;
  now?: () => string;
  idFactory?: (request: TBackgroundTaskRequest) => string;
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
