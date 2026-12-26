/**
 * Whoever started a job finds its work on the task: a worktree that is kept although no result names
 * it, because the job failed, was cancelled, threw at its start, or changed it after its answer; and one
 * that git cannot judge.
 */
import { setGlobalLoggerSink, SilentLogger } from '@robota-sdk/agent-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SubagentManager } from '../subagent-manager.js';
import { WorktreeSubagentRunner } from '../worktree-subagent-runner.js';

import type { TBackgroundTaskEvent } from '@robota-sdk/agent-interface/execution';
import type { ISubagentJobHandle, ISubagentJobResult, ISubagentSpawnRequest } from '../types.js';
import type { IPreparedSubagentWorktree } from '../worktree-subagent-runner.js';

const WORKTREE = {
  repoRoot: '/repo',
  worktreePath: '/repo/.worktrees/agent_1-ab',
  branchName: 'agent/agent_1-ab',
  baseRevision: '0123456789abcdef',
} satisfies IPreparedSubagentWorktree;

/** The fields of a task that name a kept worktree. */
const NAMED = {
  worktreePath: WORKTREE.worktreePath,
  branchName: WORKTREE.branchName,
  worktreeStatus: '?? work.txt',
  worktreeNextAction: `Review ${WORKTREE.worktreePath}, then merge or delete branch ${WORKTREE.branchName} based on 0123456789ab.`,
  worktreeBaseRevision: WORKTREE.baseRevision,
};

const GIT_IS_GONE = 'git status --porcelain failed';
/** The same of a worktree git cannot judge. */
const NAMED_UNJUDGED = {
  ...NAMED,
  worktreeStatus: `(not known: git could not be asked: ${GIT_IS_GONE})`,
};

/** What the adapter of a job finds, and how often it removed the worktree. */
interface IWorktreeState {
  clean: boolean | 'unknown';
  removed: number;
}

const REQUEST: ISubagentSpawnRequest = {
  agentType: 'general-purpose',
  label: 'Isolated job',
  parentSessionId: 'session_parent',
  mode: 'background',
  depth: 1,
  cwd: '/repo',
  prompt: 'Work',
  isolation: 'worktree',
  permissionPolicy: 'inherit-allowlist',
};

/** By the next macrotask every promise that could settle has settled. */
const settlePromises = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

// The runner logs a kept worktree too, which its own tests look at.
beforeEach(() => setGlobalLoggerSink(SilentLogger));
afterEach(() => setGlobalLoggerSink(undefined));

/**
 * An isolated job that runs until the test ends it, and whose process is gone when the test says so.
 * `duringStart` runs while its runner starts it.
 */
async function startIsolatedJob(
  duringStart: (manager: SubagentManager, taskId: string, worktree: IWorktreeState) => void = () =>
    undefined,
) {
  let answer: (result: ISubagentJobResult) => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  let leave: () => void = () => undefined;
  const result = new Promise<ISubagentJobResult>((resolve, reject) => {
    answer = resolve;
    fail = reject;
  });
  const gone = new Promise<void>((resolve) => (leave = resolve));
  const worktree: IWorktreeState = { clean: true, removed: 0 };
  let handle: ISubagentJobHandle | undefined;
  const isolated = new WorktreeSubagentRunner({
    runner: {
      start: (job) => {
        duringStart(manager, job.taskId, worktree);
        return {
          taskId: job.taskId,
          result,
          released: gone,
          cancel: () => Promise.resolve(),
          send: () => Promise.resolve(),
        };
      },
    },
    worktreeAdapter: {
      prepare: () => WORKTREE,
      isClean: () => {
        if (worktree.clean === 'unknown') throw new Error(GIT_IS_GONE);
        return worktree.clean;
      },
      getStatus: () => '?? work.txt',
      remove: () => void (worktree.removed += 1),
    },
    hookTypeExecutors: [],
    trackBackgroundHook: undefined,
  });
  const manager: SubagentManager = new SubagentManager({
    runner: { start: (job) => (handle = isolated.start(job)) },
  });
  const tasks = manager.getBackgroundTaskManager();
  const events: TBackgroundTaskEvent[] = [];
  const updated = new Promise<TBackgroundTaskEvent>((resolve) => {
    tasks.subscribe((event) => {
      events.push(event);
      if (event.type === 'background_task_updated') resolve(event);
    });
  });
  const { id } = await manager.spawn(REQUEST);
  return {
    id,
    manager,
    tasks,
    events,
    updated,
    worktree,
    fail,
    answer: () => answer({ taskId: id, output: 'done' }),
    /** The process of the job goes, and everything that follows from it has happened. */
    leave: async (): Promise<void> => {
      leave();
      await handle!.released;
      await settlePromises();
    },
  };
}

const types = (events: readonly TBackgroundTaskEvent[]): string[] => events.map(({ type }) => type);

describe('a kept worktree that no result names is on the task', () => {
  it('of a job that failed with changes', async () => {
    const job = await startIsolatedJob();
    job.worktree.clean = false;
    job.fail(new Error('the worker died'));
    await expect(job.manager.wait(job.id)).rejects.toThrow('the worker died');
    expect(job.tasks.get(job.id)).not.toHaveProperty('worktreePath');

    void job.leave();
    expect(await job.updated).toMatchObject({
      task: { id: job.id, status: 'failed', error: { message: 'the worker died' }, ...NAMED },
    });
    expect(job.tasks.get(job.id)).toMatchObject({ status: 'failed', ...NAMED });
    // What the list of agent jobs is written from.
    expect(job.manager.get(job.id)).toMatchObject({ status: 'failed', ...NAMED });
    expect(job.worktree.removed).toBe(0);
  });

  it('of a job that was cancelled with changes', async () => {
    const job = await startIsolatedJob();
    job.worktree.clean = false;
    await job.manager.cancel(job.id, 'no longer needed');
    job.fail(new Error('cancelled'));

    void job.leave();
    expect(await job.updated).toMatchObject({
      task: { status: 'cancelled', error: { message: 'no longer needed' }, ...NAMED },
    });
  });

  it('of a job cancelled while its answer, which names it, was on the way', async () => {
    const job = await startIsolatedJob();
    job.worktree.clean = false;
    await job.manager.cancel(job.id);
    job.answer();

    void job.leave();
    expect(await job.updated).toMatchObject({ task: { status: 'cancelled', ...NAMED } });
  });

  it('of a job cancelled while it was being started', async () => {
    const job = await startIsolatedJob((manager, taskId) => void manager.cancel(taskId, 'stop'));
    job.worktree.clean = false;
    job.fail(new Error('cancelled'));

    void job.leave();
    expect(await job.updated).toMatchObject({
      task: { status: 'cancelled', error: { message: 'stop' }, ...NAMED },
    });
  });

  it('of a job whose worktree changed after it had answered', async () => {
    const job = await startIsolatedJob();
    job.answer();
    await job.manager.wait(job.id);
    expect(job.tasks.get(job.id)).not.toHaveProperty('worktreePath');

    job.worktree.clean = false;
    void job.leave();
    expect(await job.updated).toMatchObject({ task: { status: 'completed', ...NAMED } });
  });

  it('of a job that threw at its start with changes', async () => {
    const job = await startIsolatedJob((_manager, _taskId, worktree) => {
      worktree.clean = false;
      throw new Error('no worker could be started');
    });

    await expect(job.manager.wait(job.id)).rejects.toThrow('no worker could be started');
    await settlePromises();
    expect(job.tasks.get(job.id)).toMatchObject({
      status: 'failed',
      error: { message: 'no worker could be started' },
      ...NAMED,
    });
    expect(types(job.events)).toContain('background_task_updated');
    expect(job.worktree.removed).toBe(0);
  });
});

describe('a worktree git cannot judge is kept and on the task', () => {
  it('of a job that answered, which keeps its answer', async () => {
    const job = await startIsolatedJob();
    job.worktree.clean = 'unknown';
    job.answer();

    await expect(job.manager.wait(job.id)).resolves.toMatchObject({
      output: 'done',
      metadata: { worktreeDecision: 'keep', ...NAMED_UNJUDGED },
    });
    await job.leave();
    expect(job.tasks.get(job.id)).toMatchObject({ status: 'completed', ...NAMED_UNJUDGED });
    expect(job.worktree.removed).toBe(0);
  });

  it.each(['completed', 'failed', 'cancelled'])(
    'of a %s job, when git fails only once the job is gone',
    async (status) => {
      const job = await startIsolatedJob();
      if (status === 'completed') {
        job.answer();
        await job.manager.wait(job.id);
      } else {
        if (status === 'cancelled') await job.manager.cancel(job.id);
        job.fail(new Error('the worker died'));
      }
      job.worktree.clean = 'unknown';

      await job.leave();
      expect(job.tasks.get(job.id)).toMatchObject({ status, ...NAMED_UNJUDGED });
      expect(types(job.events)).toContain('background_task_updated');
      expect(job.worktree.removed).toBe(0);
    },
  );
});

describe('a task is left as it ended', () => {
  it.each(['answered', 'failed', 'was cancelled'])(
    'when the job %s and its worktree is clean',
    async (outcome) => {
      const job = await startIsolatedJob();
      if (outcome === 'answered') job.answer();
      else if (outcome === 'failed') job.fail(new Error('the worker died'));
      else {
        await job.manager.cancel(job.id);
        job.fail(new Error('cancelled'));
      }
      await job.leave();

      expect(job.worktree.removed).toBe(1);
      expect(types(job.events)).not.toContain('background_task_updated');
      for (const field of Object.keys(NAMED)) {
        expect(job.tasks.get(job.id)).not.toHaveProperty(field);
      }
    },
  );

  it('when the job threw at its start and its worktree is clean', async () => {
    const job = await startIsolatedJob(() => {
      throw new Error('no worker could be started');
    });
    await expect(job.manager.wait(job.id)).rejects.toThrow('no worker could be started');
    await settlePromises();

    expect(job.worktree.removed).toBe(1);
    expect(job.tasks.get(job.id)).not.toHaveProperty('worktreePath');
    expect(types(job.events)).not.toContain('background_task_updated');
  });

  it('when its result has named the worktree already', async () => {
    const job = await startIsolatedJob();
    job.worktree.clean = false;
    job.answer();
    await job.leave();

    expect(job.tasks.get(job.id)).toMatchObject({ status: 'completed', ...NAMED });
    expect(types(job.events)).toEqual([
      'background_task_created',
      'background_task_started',
      'background_task_completed',
    ]);
  });

  it('when a runner tells of the worktree before the result that names it', async () => {
    let answer: (result: ISubagentJobResult) => void = () => undefined;
    const result = new Promise<ISubagentJobResult>((resolve) => (answer = resolve));
    const manager = new SubagentManager({
      runner: {
        start: (job) => ({
          taskId: job.taskId,
          result,
          released: Promise.resolve(NAMED),
          cancel: () => Promise.resolve(),
          send: () => Promise.resolve(),
        }),
      },
    });
    const events: TBackgroundTaskEvent[] = [];
    manager.getBackgroundTaskManager().subscribe((event) => events.push(event));
    const { id } = await manager.spawn(REQUEST);
    await settlePromises();
    expect(manager.get(id)).not.toHaveProperty('worktreePath');

    answer({ taskId: id, output: 'done', metadata: NAMED });
    await manager.wait(id);
    await settlePromises();
    expect(manager.get(id)).toMatchObject({ status: 'completed', ...NAMED });
    expect(types(events)).not.toContain('background_task_updated');
  });

  it('when it was closed before the job was gone', async () => {
    const job = await startIsolatedJob();
    job.worktree.clean = false;
    job.fail(new Error('the worker died'));
    await expect(job.manager.wait(job.id)).rejects.toThrow('the worker died');
    await job.manager.close(job.id);
    await job.leave();

    expect(types(job.events).at(-1)).toBe('background_task_closed');
  });
});

describe('`whenReleased` of a task', () => {
  it('is over once its worktree is on the task, and not while its process is still there', async () => {
    const job = await startIsolatedJob();
    job.worktree.clean = false;
    await job.manager.cancel(job.id, 'stop');
    job.fail(new Error('cancelled'));
    let over = false;
    // Looked at in the very continuation: the worktree is named before anyone is told.
    const named = job.tasks.whenReleased(job.id).then(() => {
      over = true;
      return job.tasks.get(job.id);
    });

    await settlePromises();
    expect(over).toBe(false);

    void job.leave();
    expect(await named).toMatchObject({ status: 'cancelled', ...NAMED });
  });

  it('is over for a job cancelled while it was being started, once its process is gone', async () => {
    const job = await startIsolatedJob((manager, taskId) => void manager.cancel(taskId, 'stop'));
    job.worktree.clean = false;
    job.fail(new Error('cancelled'));
    let over = false;
    const named = job.tasks.whenReleased(job.id).then(() => {
      over = true;
      return job.tasks.get(job.id);
    });

    await settlePromises();
    expect(over).toBe(false);

    void job.leave();
    expect(await named).toMatchObject({ status: 'cancelled', ...NAMED });
  });

  it('is over at once when its runner does not say when it lets go', async () => {
    const manager = new SubagentManager({
      runner: {
        start: ({ taskId }) => ({
          taskId,
          result: new Promise<never>(() => undefined),
          cancel: () => Promise.resolve(),
          send: () => Promise.resolve(),
        }),
      },
    });
    const { id } = await manager.spawn(REQUEST);

    await expect(manager.getBackgroundTaskManager().whenReleased(id)).resolves.toBeUndefined();
  });
});
