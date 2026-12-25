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
import type { TBackgroundPrimitive } from '../background-tasks/index.js';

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
  /** Whether `remove` would lose nothing: neither uncommitted changes nor commits the job made. */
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
      this.removeUnlessChanged(job, worktree);
      throw error;
    }
    return this.createHandle(handle, job, worktree);
  }

  private createHandle(
    handle: ISubagentJobHandle,
    job: ISubagentJobStart,
    worktree: IPreparedSubagentWorktree,
  ): ISubagentJobHandle {
    let keptByResult = false;
    const result = handle.result.then((inner) => {
      const keep = !this.options.worktreeAdapter.isClean(worktree);
      const decided = withWorktreeDecision(inner, keep, this.options, worktree);
      keptByResult = keep;
      return decided;
    });
    // The process of the job works in the worktree until it is gone, which can be well after its answer.
    const released = result
      .then(
        () => handle.released,
        () => handle.released,
      )
      .then(() => {
        if (!keptByResult) this.removeUnlessChanged(job, worktree);
      });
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
   * Removes the worktree of a job of which nothing runs any more. One that has changes is kept: they
   * were made after the job answered, or by a job that never did, so no result names them and they are
   * logged. Never throws: the job's own outcome stands, whatever becomes of its worktree.
   */
  private removeUnlessChanged(job: ISubagentJobStart, worktree: IPreparedSubagentWorktree): void {
    const { worktreePath, branchName } = worktree;
    try {
      if (!this.options.worktreeAdapter.isClean(worktree)) {
        logger.warn('worktree kept: it has changes no job result names', {
          taskId: job.taskId,
          worktreePath,
          branchName,
        });
        return;
      }
      this.options.worktreeAdapter.remove(worktree);
    } catch (error) {
      logger.warn('worktree could not be removed', {
        taskId: job.taskId,
        worktreePath,
        branchName,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    this.fireHook('WorktreeRemove', job, worktree, true);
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
 * identity anywhere in the repo, which is why a rejected draft that read `worktreePath` as a caller
 * field and proposed deleting these lines would have severed the containment branch
 * `subagentExecutionRoot` guards.
 *
 * `request.cwd` is deliberately NOT rewritten any more. Setting both it and `worktreePath` gave the
 * execution root two carriers that could disagree, which is the duplication `subagentExecutionRoot` exists to
 * prevent; the envelope plus `subagentExecutionRoot` is the single answer.
 *
 * The branch RELOCATES rather than disappears. It was on the request, where a caller could not know
 * it; it is a genuine fact about an isolated run, so it moves to the envelope beside the path. Nothing
 * in this tree reads it yet, and that is not a reason to drop it — this is a library, and
 * `project-structure.md` makes removing an unconsumed public surface a product decision rather than a
 * grep result.
 */
function createWorktreeJob(
  job: ISubagentJobStart,
  worktree: IPreparedSubagentWorktree,
): ISubagentJobStart {
  return { ...job, worktree: { path: worktree.worktreePath, branch: worktree.branchName } };
}

/**
 * Says what was decided for the worktree when the job answered: `keep` when it has changes, with what
 * is needed to act on them, or `remove`. The removal follows once nothing of the job runs in it (the
 * handle's `released`), so the result does not claim it.
 */
function withWorktreeDecision(
  result: ISubagentJobResult,
  keep: boolean,
  options: IWorktreeSubagentRunnerOptions,
  worktree: IPreparedSubagentWorktree,
): ISubagentJobResult {
  return {
    ...result,
    metadata: mergeMetadata(
      result.metadata,
      keep
        ? withOptionalMetadata({
            isolation: 'worktree',
            worktreeDecision: 'keep',
            worktreePath: worktree.worktreePath,
            branchName: worktree.branchName,
            worktreeBaseRevision: worktree.baseRevision,
            parentWorktreeStatus: worktree.parentStatus,
            worktreeStatus: getWorktreeStatus(options, worktree),
            worktreeNextAction: formatWorktreeNextAction(worktree),
          })
        : { isolation: 'worktree', worktreeDecision: 'remove' },
    ),
  };
}

function getWorktreeStatus(
  options: IWorktreeSubagentRunnerOptions,
  worktree: IPreparedSubagentWorktree,
): string {
  const status = options.worktreeAdapter.getStatus?.(worktree).trimEnd();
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

function mergeMetadata(
  existing: Record<string, TBackgroundPrimitive> | undefined,
  next: Record<string, TBackgroundPrimitive>,
): Record<string, TBackgroundPrimitive> {
  return { ...(existing ?? {}), ...next };
}

function withOptionalMetadata(
  metadata: Record<string, TBackgroundPrimitive | undefined>,
): Record<string, TBackgroundPrimitive> {
  return Object.fromEntries(
    Object.entries(metadata).filter((entry): entry is [string, TBackgroundPrimitive] => {
      const value = entry[1];
      return value !== undefined;
    }),
  );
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
