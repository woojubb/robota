import {
  createLogger,
  runHooks,
  type IHookInput,
  type IHookTypeExecutor,
  type THookEvent,
  type THooksConfig,
  type TTrackBackgroundHook,
} from '@robota-sdk/agent-core';

import type {
  ISubagentJobHandle,
  ISubagentJobResult,
  ISubagentJobStart,
  ISubagentRunner,
} from './types.js';
import type { IKeptTaskWorktree } from '../background-tasks/index.js';

const logger = createLogger('WorktreeSubagentRunner');

const SHORT_REVISION_LENGTH = 12;

export interface ISubagentWorktreePrepareRequest {
  taskId: string;
  cwd: string;
}

export interface IPreparedSubagentWorktree {
  repoRoot: string;
  worktreePath: string;
  branchName: string;
  baseRevision?: string;
  parentStatus?: string;
}

export interface ISubagentWorktreeAdapter {
  prepare(request: ISubagentWorktreePrepareRequest): IPreparedSubagentWorktree;
  /**
   * Whether `remove` would lose nothing: neither uncommitted changes nor commits the job made. It throws
   * when it cannot tell; the worktree is then kept, and the message says why on the task.
   */
  isClean(worktree: IPreparedSubagentWorktree): boolean;
  /** What makes the worktree not clean, for whoever is to act on it. */
  getStatus?(worktree: IPreparedSubagentWorktree): string;
  remove(worktree: IPreparedSubagentWorktree): void;
}

export interface IWorktreeSubagentRunnerOptions {
  runner: ISubagentRunner;
  worktreeAdapter: ISubagentWorktreeAdapter;
  hooks?: THooksConfig;
  /**
   * Runs the `WorktreeCreate` / `WorktreeRemove` hooks. Required: the executors that run a hook
   * need a host (a shell, the network), so the composition root supplies them.
   */
  hookTypeExecutors: readonly IHookTypeExecutor[];
  /**
   * Hands those hooks, which nothing here awaits, to the owner that knows when they have ended, and
   * from a job's answer on also the removal of its worktree, which fires the last of them. Stated even
   * when there is none (`undefined`): then only the job's handle (`released`) can be followed.
   */
  trackBackgroundHook: TTrackBackgroundHook | undefined;
}

export function createWorktreeSubagentRunner(
  options: IWorktreeSubagentRunnerOptions,
): ISubagentRunner {
  return new WorktreeSubagentRunner(options);
}

export class WorktreeSubagentRunner implements ISubagentRunner {
  private readonly hookTypeExecutors: readonly IHookTypeExecutor[];

  constructor(private readonly options: IWorktreeSubagentRunnerOptions) {
    this.hookTypeExecutors = options.hookTypeExecutors;
  }

  start(job: ISubagentJobStart): ISubagentJobHandle {
    if (job.request.isolation !== 'worktree') {
      return this.options.runner.start(job);
    }

    // What the inner runner would refuse, it refuses before a worktree exists or a hook fires.
    this.options.runner.preflight?.(job);
    const worktree = this.options.worktreeAdapter.prepare({
      taskId: job.taskId,
      cwd: job.request.cwd,
    });
    this.fireHook('WorktreeCreate', job, worktree, false);
    let handle: ISubagentJobHandle;
    try {
      handle = this.options.runner.start(createWorktreeJob(job, worktree));
    } catch (error) {
      // Nothing of a job that throws at its start is left running.
      const kept = this.removeUnlessChanged(job, worktree);
      if (!kept) throw error;
      return failedAtStart(job, kept, error);
    }
    return this.createHandle(handle, job, worktree);
  }

  private createHandle(
    handle: ISubagentJobHandle,
    job: ISubagentJobStart,
    worktree: IPreparedSubagentWorktree,
  ): ISubagentJobHandle {
    let keptAtAnswer: IKeptTaskWorktree | undefined;
    const result = handle.result.then((inner) => {
      keptAtAnswer = keptUnlessClean(this.options, worktree);
      return withWorktreeDecision(inner, keptAtAnswer);
    });
    // The process of the job works in the worktree until it is gone, which can be well after its answer.
    const released = result
      .then(
        () => handle.released,
        () => handle.released,
      )
      .then(() => keptAtAnswer ?? this.removeUnlessChanged(job, worktree));
    // From the answer on, whoever ends the parent session can wait for the removal and its hook. A job
    // that still runs is not theirs to wait for: they cancel it, which brings its result.
    const follow = (): void => this.options.trackBackgroundHook?.(released);
    void result.then(follow, follow);
    // The transcript lives where the inner runner put it, whatever directory the job ran in, so the
    // paths, the paged read and the sealedness of the inner handle are this handle's too.
    const wrapped: ISubagentJobHandle = {
      taskId: handle.taskId,
      ...(handle.pid !== undefined ? { pid: handle.pid } : {}),
      ...(handle.logPath !== undefined ? { logPath: handle.logPath } : {}),
      ...(handle.transcriptPath !== undefined ? { transcriptPath: handle.transcriptPath } : {}),
      ...(handle.transcriptSealed === true ? { transcriptSealed: true as const } : {}),
      result,
      released,
      cancel: (reason?: string) => handle.cancel(reason),
      send: (prompt) => handle.send(prompt),
    };
    const readLog = handle.readLog;
    if (readLog) wrapped.readLog = (cursor) => readLog(cursor);
    return wrapped;
  }

  /**
   * Removes the worktree of a job of which nothing runs any more. One that is not known to be clean is
   * kept and returned, since no result names it: the job never gave an answer, or the worktree was clean
   * at the answer and has changed since, or git cannot be asked now. It is logged too, for a session that
   * ends before anyone reads the task. Never throws: the job's own outcome stands, whatever becomes of
   * its worktree.
   */
  private removeUnlessChanged(
    job: ISubagentJobStart,
    worktree: IPreparedSubagentWorktree,
  ): IKeptTaskWorktree | undefined {
    const { worktreePath, branchName } = worktree;
    const kept = keptUnlessClean(this.options, worktree);
    if (kept) {
      logger.warn('worktree kept, and no job result names it', {
        taskId: job.taskId,
        worktreePath,
        branchName,
        status: kept.worktreeStatus,
        next: kept.worktreeNextAction,
      });
      return kept;
    }
    try {
      this.options.worktreeAdapter.remove(worktree);
    } catch (error) {
      logger.warn('worktree could not be removed', {
        taskId: job.taskId,
        worktreePath,
        branchName,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
    this.fireHook('WorktreeRemove', job, worktree, true);
    return undefined;
  }

  private fireHook(
    event: THookEvent,
    job: ISubagentJobStart,
    worktree: IPreparedSubagentWorktree,
    removed: boolean,
  ): void {
    fireWorktreeHook(this.options, this.hookTypeExecutors, event, job, worktree, removed);
  }
}

/**
 * The worktree identity goes on the ENVELOPE, not back onto the request.
 *
 * The request models what the CALLER asked for, and the worktree does not exist when a caller builds
 * one — `prepare()` creates it here, inside the runner. This function is the ONLY producer of that
 * identity anywhere in the repo: without it `subagentExecutionRoot` would answer with
 * `request.cwd`, outside the worktree.
 *
 * `request.cwd` is deliberately NOT rewritten. Setting it to the worktree's path as well would give
 * the execution root two carriers that could disagree; the envelope plus `subagentExecutionRoot` is
 * the single answer.
 *
 * The branch goes on the envelope beside the path. Nothing in this tree reads it, and that is not a
 * reason to drop it: see `ISubagentJobStart.worktree`.
 */
function createWorktreeJob(
  job: ISubagentJobStart,
  worktree: IPreparedSubagentWorktree,
): ISubagentJobStart {
  return { ...job, worktree: { path: worktree.worktreePath, branch: worktree.branchName } };
}

/**
 * Says what was decided for the worktree when the job answered: `keep` unless it is known to be clean,
 * with what is needed to act on it, or `remove`. The removal follows once nothing of the job runs in
 * it (the handle's `released`), so the result does not claim it.
 */
function withWorktreeDecision(
  result: ISubagentJobResult,
  kept: IKeptTaskWorktree | undefined,
): ISubagentJobResult {
  return {
    ...result,
    metadata: {
      ...result.metadata,
      isolation: 'worktree',
      ...(kept ? { worktreeDecision: 'keep', ...kept } : { worktreeDecision: 'remove' }),
    },
  };
}

/**
 * The handle of a job that threw at its start and left a worktree to keep: it has failed already, and
 * its `released` names the worktree, which a throw could not.
 */
function failedAtStart(
  job: ISubagentJobStart,
  kept: IKeptTaskWorktree,
  reason: unknown,
): ISubagentJobHandle {
  const result = Promise.reject<never>(reason);
  void result.catch(() => undefined);
  return {
    taskId: job.taskId,
    result,
    released: Promise.resolve(kept),
    cancel: () => Promise.resolve(),
    send: () => Promise.reject(new Error('The subagent failed at its start and takes no prompt.')),
  };
}

/**
 * The one judgement of a worktree: `undefined` when it is clean, so a removal loses nothing, and what
 * names it otherwise. One that cannot be judged may hold the work of the job, so it is kept as well.
 */
function keptUnlessClean(
  options: IWorktreeSubagentRunnerOptions,
  worktree: IPreparedSubagentWorktree,
): IKeptTaskWorktree | undefined {
  try {
    if (options.worktreeAdapter.isClean(worktree)) return undefined;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return describeKeptWorktree(worktree, `(not known: git could not be asked: ${reason})`);
  }
  return describeKeptWorktree(worktree, getWorktreeStatus(options, worktree));
}

/** What whoever is to act on a kept worktree needs to know of it. */
function describeKeptWorktree(
  worktree: IPreparedSubagentWorktree,
  worktreeStatus: string,
): IKeptTaskWorktree {
  const { worktreePath, branchName, baseRevision, parentStatus } = worktree;
  return {
    worktreePath,
    branchName,
    ...(baseRevision !== undefined ? { worktreeBaseRevision: baseRevision } : {}),
    ...(parentStatus !== undefined ? { parentWorktreeStatus: parentStatus } : {}),
    worktreeStatus,
    worktreeNextAction: formatWorktreeNextAction(worktree),
  };
}

function getWorktreeStatus(
  options: IWorktreeSubagentRunnerOptions,
  worktree: IPreparedSubagentWorktree,
): string {
  let status: string | undefined;
  try {
    status = options.worktreeAdapter.getStatus?.(worktree).trimEnd();
  } catch {
    // allow-fallback: the worktree is kept and named all the same; only what changed in it is unknown.
  }
  return status && status.length > 0 ? status : '(changes or commits not described)';
}

function formatWorktreeNextAction(worktree: IPreparedSubagentWorktree): string {
  const revision = worktree.baseRevision
    ? ` based on ${worktree.baseRevision.slice(0, SHORT_REVISION_LENGTH)}`
    : '';
  const parentRisk = worktree.parentStatus?.trim()
    ? ' Parent checkout had uncommitted changes when this worktree was created; review the base before merging.'
    : '';
  return `Review ${worktree.worktreePath}, then merge or delete branch ${worktree.branchName}${revision}.${parentRisk}`;
}

function fireWorktreeHook(
  options: IWorktreeSubagentRunnerOptions,
  hookTypeExecutors: readonly IHookTypeExecutor[],
  event: THookEvent,
  job: ISubagentJobStart,
  worktree: IPreparedSubagentWorktree,
  removed: boolean,
): void {
  const input: IHookInput = {
    session_id: job.request.parentSessionId,
    cwd: worktree.repoRoot,
    hook_event_name: event,
    tool_name: 'Agent',
    tool_input: {
      taskId: job.taskId,
      agentType: job.request.agentType,
      worktreePath: worktree.worktreePath,
      branchName: worktree.branchName,
      removed,
    },
  };
  // Notifications, not vetoes (packages/agent-cli/docs/design/subagent-wiring.md), so nothing here
  // awaits them: their owner knows when they have ended, and a failure is said rather than dropped.
  const hook = runHooks(options.hooks, event, input, hookTypeExecutors).catch((error: unknown) => {
    logger.warn('worktree hook failed', {
      event,
      taskId: job.taskId,
      worktreePath: worktree.worktreePath,
      error: error instanceof Error ? error.message : String(error),
    });
  });
  options.trackBackgroundHook?.(hook);
}
