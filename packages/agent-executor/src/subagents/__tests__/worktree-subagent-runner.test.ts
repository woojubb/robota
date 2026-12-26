import { BackgroundHooks, setGlobalLoggerSink, SilentLogger } from '@robota-sdk/agent-core';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { subagentExecutionRoot } from '../execution-root.js';
import type { IHookInput, THookOutcome, IHookTypeExecutor } from '@robota-sdk/agent-core';
import type {
  ISubagentJobHandle,
  ISubagentJobResult,
  ISubagentJobStart,
  ISubagentRunner,
} from '../index.js';
import type { TBackgroundTaskIsolation } from '../../background-tasks/index.js';
import {
  WorktreeSubagentRunner,
  type IPreparedSubagentWorktree,
  type ISubagentWorktreeAdapter,
  type IWorktreeSubagentRunnerOptions,
} from '../worktree-subagent-runner.js';

interface ICapturedRunner {
  runner: ISubagentRunner;
  getJob: () => ISubagentJobStart | undefined;
}

interface IFakeWorktreeAdapter extends ISubagentWorktreeAdapter {
  removed: IPreparedSubagentWorktree[];
  status: string;
  worktree: IPreparedSubagentWorktree;
}

const TEST_WORKTREE: IPreparedSubagentWorktree = {
  repoRoot: '/repo',
  worktreePath: '/repo/.fixture-state/worktrees/agent_1',
  branchName: 'agent/worker_1',
};

function createJob(isolation?: TBackgroundTaskIsolation): ISubagentJobStart {
  return {
    taskId: 'agent_1',
    request: {
      agentType: 'tester',
      label: 'Tester',
      parentSessionId: 'session_1',
      mode: 'background',
      depth: 1,
      cwd: '/repo',
      prompt: 'do work',
      permissionPolicy: 'inherit-allowlist',
      ...(isolation ? { isolation } : {}),
    },
  };
}

function createCapturedRunner(onStart?: (job: ISubagentJobStart) => void): ICapturedRunner {
  let capturedJob: ISubagentJobStart | undefined;
  return {
    getJob: () => capturedJob,
    runner: {
      start(job: ISubagentJobStart): ISubagentJobHandle {
        capturedJob = job;
        onStart?.(job);
        return {
          taskId: job.taskId,
          result: Promise.resolve({
            taskId: job.taskId,
            output: 'completed',
            metadata: { existing: 'value' },
          }),
          cancel: () => Promise.resolve(),
          send: () => Promise.resolve(),
        };
      },
    },
  };
}

function createAdapter(clean: boolean, status = '?? dirty.txt'): IFakeWorktreeAdapter {
  return {
    removed: [],
    status,
    worktree: TEST_WORKTREE,
    prepare() {
      return this.worktree;
    },
    isClean: () => clean,
    getStatus() {
      return this.status;
    },
    remove(worktree) {
      this.removed.push(worktree);
    },
  };
}

function createDeferredResult(): {
  promise: Promise<ISubagentJobResult>;
  resolve: (result: ISubagentJobResult) => void;
  reject: (error: Error) => void;
} {
  let resolveFn: (result: ISubagentJobResult) => void = () => undefined;
  let rejectFn: (error: Error) => void = () => undefined;
  const promise = new Promise<ISubagentJobResult>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });
  promise.catch(() => undefined);
  return { promise, resolve: resolveFn, reject: rejectFn };
}

function getStringMetadata(result: Record<string, string | number | boolean>, key: string): string {
  const value = result[key];
  if (typeof value !== 'string') throw new Error(`Expected string metadata for ${key}`);
  return value;
}

describe('WorktreeSubagentRunner', () => {
  it('runs isolated jobs in a prepared worktree and removes clean worktrees', async () => {
    const adapter = createAdapter(true);
    const captured = createCapturedRunner();
    const runner = new WorktreeSubagentRunner({
      runner: captured.runner,
      worktreeAdapter: adapter,
      hookTypeExecutors: [],
      trackBackgroundHook: undefined,
    });

    const handle = runner.start(createJob('worktree'));
    const result = await handle.result;
    await handle.released;

    // The runner does not rewrite `request.cwd` to the worktree. The request keeps what the CALLER
    // asked for; the worktree the runner PREPARED rides on the envelope, and
    // `subagentExecutionRoot` is the single answer to which of the two the child runs in. Rewriting
    // cwd as well would give that rule two carriers that could disagree.
    expect(captured.getJob()?.request.cwd).toBe('/repo');
    expect(captured.getJob()?.worktree?.path).toBe(TEST_WORKTREE.worktreePath);
    expect(subagentExecutionRoot(captured.getJob()!)).toBe(TEST_WORKTREE.worktreePath);
    expect(adapter.removed).toEqual([TEST_WORKTREE]);
    expect(result.metadata).toEqual({
      existing: 'value',
      isolation: 'worktree',
      worktreeDecision: 'remove',
    });
  });

  it('preserves dirty worktrees and returns handoff metadata', async () => {
    const adapter = createAdapter(false);
    const captured = createCapturedRunner();
    const runner = new WorktreeSubagentRunner({
      runner: captured.runner,
      worktreeAdapter: adapter,
      hookTypeExecutors: [],
      trackBackgroundHook: undefined,
    });

    const handle = runner.start(createJob('worktree'));
    const result = await handle.result;
    await handle.released;
    const metadata = result.metadata ?? {};

    expect(adapter.removed).toEqual([]);
    expect(getStringMetadata(metadata, 'worktreePath')).toBe(TEST_WORKTREE.worktreePath);
    expect(getStringMetadata(metadata, 'branchName')).toBe(TEST_WORKTREE.branchName);
    expect(metadata.worktreeDecision).toBe('keep');
    expect(getStringMetadata(metadata, 'worktreeStatus')).toBe('?? dirty.txt');
    expect(getStringMetadata(metadata, 'worktreeNextAction')).toContain(TEST_WORKTREE.worktreePath);
    expect(getStringMetadata(metadata, 'worktreeNextAction')).toContain(TEST_WORKTREE.branchName);
  });

  it('claims no kind of change for a kept worktree whose adapter describes none', async () => {
    const runner = new WorktreeSubagentRunner({
      runner: createCapturedRunner().runner,
      worktreeAdapter: createAdapter(false, ''),
      hookTypeExecutors: [],
      trackBackgroundHook: undefined,
    });

    const result = await runner.start(createJob('worktree')).result;

    expect(result.metadata?.['worktreeStatus']).toBe('(changes or commits not described)');
  });

  it('removes a clean worktree when the delegated job fails', async () => {
    const adapter = createAdapter(true);
    const failingRunner: ISubagentRunner = {
      start(job: ISubagentJobStart): ISubagentJobHandle {
        return {
          taskId: job.taskId,
          result: Promise.reject(new Error('worker failed')),
          cancel: () => Promise.resolve(),
          send: () => Promise.resolve(),
        };
      },
    };
    const runner = new WorktreeSubagentRunner({
      runner: failingRunner,
      worktreeAdapter: adapter,
      hookTypeExecutors: [],
      trackBackgroundHook: undefined,
    });

    const handle = runner.start(createJob('worktree'));
    await expect(handle.result).rejects.toThrow('worker failed');
    await handle.released;
    expect(adapter.removed).toEqual([TEST_WORKTREE]);
  });

  it('removes a clean worktree when delegated startup throws synchronously', () => {
    const adapter = createAdapter(true);
    const failingRunner: ISubagentRunner = {
      start(): ISubagentJobHandle {
        throw new Error('startup failed');
      },
    };
    const runner = new WorktreeSubagentRunner({
      runner: failingRunner,
      worktreeAdapter: adapter,
      hookTypeExecutors: [],
      trackBackgroundHook: undefined,
    });

    expect(() => runner.start(createJob('worktree'))).toThrow('startup failed');
    expect(adapter.removed).toEqual([TEST_WORKTREE]);
  });

  it('names the worktree that a job which threw at its start left with changes', async () => {
    setGlobalLoggerSink(SilentLogger);
    onTestFinished(() => setGlobalLoggerSink(undefined));
    const adapter = createAdapter(false);
    const runner = new WorktreeSubagentRunner({
      runner: {
        start(): ISubagentJobHandle {
          throw new Error('startup failed');
        },
      },
      worktreeAdapter: adapter,
      hookTypeExecutors: [],
      trackBackgroundHook: undefined,
    });

    const handle = runner.start(createJob('worktree'));

    expect(handle.taskId).toBe('agent_1');
    await expect(handle.result).rejects.toThrow('startup failed');
    await expect(handle.released).resolves.toMatchObject({
      worktreePath: TEST_WORKTREE.worktreePath,
      branchName: TEST_WORKTREE.branchName,
      worktreeStatus: '?? dirty.txt',
    });
    await expect(handle.send('and another thing')).rejects.toThrow('failed at its start');
    await expect(handle.cancel()).resolves.toBeUndefined();
    expect(adapter.removed).toEqual([]);
  });

  it('removes a clean worktree when an isolated job is cancelled', async () => {
    const adapter = createAdapter(true);
    const deferred = createDeferredResult();
    const cancellableRunner: ISubagentRunner = {
      start(job: ISubagentJobStart): ISubagentJobHandle {
        return {
          taskId: job.taskId,
          result: deferred.promise,
          cancel: () => Promise.resolve(),
          send: () => Promise.resolve(),
        };
      },
    };
    const runner = new WorktreeSubagentRunner({
      runner: cancellableRunner,
      worktreeAdapter: adapter,
      hookTypeExecutors: [],
      trackBackgroundHook: undefined,
    });

    const handle = runner.start(createJob('worktree'));
    await handle.cancel('stop requested');
    deferred.reject(new Error('stop requested'));
    await expect(handle.result).rejects.toThrow('stop requested');
    await handle.released;

    expect(adapter.removed).toEqual([TEST_WORKTREE]);
  });

  it('preserves a dirty worktree when an isolated job is cancelled', async () => {
    const adapter = createAdapter(false);
    const deferred = createDeferredResult();
    const cancellableRunner: ISubagentRunner = {
      start(job: ISubagentJobStart): ISubagentJobHandle {
        return {
          taskId: job.taskId,
          result: deferred.promise,
          cancel: () => Promise.resolve(),
          send: () => Promise.resolve(),
        };
      },
    };
    const runner = new WorktreeSubagentRunner({
      runner: cancellableRunner,
      worktreeAdapter: adapter,
      hookTypeExecutors: [],
      trackBackgroundHook: undefined,
    });

    const handle = runner.start(createJob('worktree'));
    await handle.cancel('stop requested');
    deferred.reject(new Error('stop requested'));
    await handle.released;

    expect(adapter.removed).toEqual([]);
  });

  it('includes base revision and parent status in dirty worktree handoff metadata', async () => {
    const adapter = createAdapter(false, ' M changed.ts');
    adapter.worktree = {
      ...TEST_WORKTREE,
      baseRevision: '1234567890abcdef',
      parentStatus: ' M README.md',
    };
    const captured = createCapturedRunner();
    const runner = new WorktreeSubagentRunner({
      runner: captured.runner,
      worktreeAdapter: adapter,
      hookTypeExecutors: [],
      trackBackgroundHook: undefined,
    });

    const result = await runner.start(createJob('worktree')).result;

    expect(result.metadata).toMatchObject({
      worktreeBaseRevision: '1234567890abcdef',
      parentWorktreeStatus: ' M README.md',
    });
    expect(getStringMetadata(result.metadata ?? {}, 'worktreeNextAction')).toContain(
      'Parent checkout had uncommitted changes',
    );
  });

  it('delegates non-worktree jobs without changing cwd', async () => {
    const adapter = createAdapter(true);
    const captured = createCapturedRunner();
    const runner = new WorktreeSubagentRunner({
      runner: captured.runner,
      worktreeAdapter: adapter,
      hookTypeExecutors: [],
      trackBackgroundHook: undefined,
    });

    const result = await runner.start(createJob()).result;

    expect(captured.getJob()?.request.cwd).toBe('/repo');
    expect(adapter.removed).toEqual([]);
    expect(result.metadata).toEqual({ existing: 'value' });
  });

  it('fires worktree lifecycle hooks around clean worktree execution', async () => {
    const hookInputs: IHookInput[] = [];
    const hookExecutor: IHookTypeExecutor = {
      type: 'prompt',
      execute: async (_definition, input): Promise<THookOutcome> => {
        hookInputs.push(input);
        return { outcome: 'allow', source: 'prompt', stdout: '' };
      },
    };
    const owner = new BackgroundHooks();
    const runner = new WorktreeSubagentRunner({
      runner: createCapturedRunner().runner,
      worktreeAdapter: createAdapter(true),
      hookTypeExecutors: [hookExecutor],
      trackBackgroundHook: owner.track,
      hooks: {
        WorktreeCreate: [{ matcher: 'Agent', hooks: [{ type: 'prompt', prompt: 'create' }] }],
        WorktreeRemove: [{ matcher: 'Agent', hooks: [{ type: 'prompt', prompt: 'remove' }] }],
      },
    });

    await runner.start(createJob('worktree')).result;
    await owner.whenSettled();

    expect(hookInputs.map((input) => input.hook_event_name)).toEqual([
      'WorktreeCreate',
      'WorktreeRemove',
    ]);
    expect(hookInputs[0]?.tool_input).toMatchObject({ taskId: 'agent_1', removed: false });
    expect(hookInputs[1]?.tool_input).toMatchObject({ taskId: 'agent_1', removed: true });
  });
});

/**
 * `/fork` runs in a worktree by default, so a handle the worktree runner rebuilds must
 * keep what the inner runner's handle offers for its transcript — the paged read, the paths and the
 * in-memory fact that the transcript is sealed — or the parent can neither read the log nor say it is
 * sealed.
 */
describe('WorktreeSubagentRunner keeps the transcript of the handle it wraps', () => {
  it('forwards the log read, the transcript and log paths, and sealedness', async () => {
    const pages: unknown[] = [];
    const inner: ISubagentRunner = {
      start(job) {
        return {
          taskId: job.taskId,
          logPath: '/logs/session_1/subagents/session_fork.jsonl',
          transcriptPath: '/logs/session_1/subagents/session_fork.jsonl',
          transcriptSealed: true,
          result: Promise.resolve({ taskId: job.taskId, output: 'done' }),
          cancel: () => Promise.resolve(),
          send: () => Promise.resolve(),
          readLog: async (cursor) => {
            pages.push(cursor);
            return { taskId: job.taskId, lines: ['a record'] };
          },
        };
      },
    };
    const runner = new WorktreeSubagentRunner({
      runner: inner,
      worktreeAdapter: createAdapter(true),
      hookTypeExecutors: [],
      trackBackgroundHook: undefined,
    });

    const handle = runner.start(createJob('worktree'));
    const page = await handle.readLog?.({ offset: 3 });
    await handle.result;

    expect(handle.transcriptPath).toBe('/logs/session_1/subagents/session_fork.jsonl');
    expect(handle.logPath).toBe('/logs/session_1/subagents/session_fork.jsonl');
    expect(handle.transcriptSealed).toBe(true);
    expect(page).toEqual({ taskId: 'agent_1', lines: ['a record'] });
    expect(pages).toEqual([{ offset: 3 }]);
  });

  it('adds only the end of its worktree when the wrapped handle has none of the optional ones', () => {
    const runner = new WorktreeSubagentRunner({
      runner: createCapturedRunner().runner,
      worktreeAdapter: createAdapter(true),
      hookTypeExecutors: [],
      trackBackgroundHook: undefined,
    });

    const handle = runner.start(createJob('worktree'));

    expect(Object.keys(handle).sort()).toEqual(['cancel', 'released', 'result', 'send', 'taskId']);
  });

  /** A started isolated job whose wrapped handle the test settles, and the order it settles in. */
  function startReleasableJob(
    adapter: IFakeWorktreeAdapter = createAdapter(true),
    owned: Partial<IWorktreeSubagentRunnerOptions> = {},
  ) {
    const inner = createDeferredResult();
    let releaseInner: () => void = () => undefined;
    const innerReleased = new Promise<void>((resolve) => {
      releaseInner = resolve;
    });
    const handle = new WorktreeSubagentRunner({
      runner: {
        start: (job: ISubagentJobStart): ISubagentJobHandle => ({
          taskId: job.taskId,
          result: inner.promise,
          released: innerReleased,
          cancel: () => Promise.resolve(),
          send: () => Promise.resolve(),
        }),
      },
      worktreeAdapter: adapter,
      hookTypeExecutors: [],
      trackBackgroundHook: undefined,
      ...owned,
    }).start(createJob('worktree'));
    const order: string[] = [];
    const settled = (): unknown => order.push('result');
    const result = handle.result.then(settled, settled);
    const released = handle.released?.then(() => order.push('released'));
    return { handle, inner, releaseInner, result, released, order };
  }

  /** The warnings of this test, as one text each. */
  function recordWarnings(): string[] {
    const warnings: string[] = [];
    setGlobalLoggerSink({
      ...SilentLogger,
      warn: (...args) => void warnings.push(JSON.stringify(args)),
    });
    onTestFinished(() => setGlobalLoggerSink(undefined));
    return warnings;
  }

  /** By the next macrotask every promise that could settle has settled. */
  const settlePromises = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

  it('removes the worktree only once nothing of the job it wraps is left', async () => {
    const adapter = createAdapter(true);
    const { handle, inner, releaseInner } = startReleasableJob(adapter);

    inner.resolve({ taskId: 'agent_1', output: 'done' });
    await expect(handle.result).resolves.toMatchObject({
      metadata: { worktreeDecision: 'remove' },
    });
    await settlePromises();
    expect(adapter.removed).toEqual([]);

    releaseInner();
    await handle.released;
    expect(adapter.removed).toEqual([TEST_WORKTREE]);
  });

  it('keeps what a hook of the job changed after its answer, and says so', async () => {
    const warnings = recordWarnings();
    let clean = true;
    const adapter = { ...createAdapter(true), isClean: () => clean };
    const { handle, inner, releaseInner } = startReleasableJob(adapter);

    inner.resolve({ taskId: 'agent_1', output: 'done' });
    await handle.result;
    clean = false;
    releaseInner();
    const kept = await handle.released;

    expect(adapter.removed).toEqual([]);
    expect(kept).toEqual({
      worktreePath: TEST_WORKTREE.worktreePath,
      branchName: TEST_WORKTREE.branchName,
      worktreeStatus: '?? dirty.txt',
      worktreeNextAction: expect.stringContaining(`branch ${TEST_WORKTREE.branchName}`),
    });
    expect(warnings).toEqual([expect.stringContaining(TEST_WORKTREE.worktreePath)]);
    // Whoever reads only the log is told what to do with it as well.
    expect(warnings[0]).toContain(kept!.worktreeNextAction);
  });

  it.each(['answered', 'failed'])(
    'keeps and names the worktree of a job that %s when what changed in it cannot be described',
    async (outcome) => {
      recordWarnings();
      const adapter = createAdapter(false);
      adapter.getStatus = () => {
        throw new Error('git is gone');
      };
      const { handle, inner, releaseInner } = startReleasableJob(adapter);

      if (outcome === 'answered') inner.resolve({ taskId: 'agent_1', output: 'done' });
      else inner.reject(new Error('the job failed'));
      releaseInner();

      await expect(handle.released).resolves.toMatchObject({
        worktreePath: TEST_WORKTREE.worktreePath,
        worktreeStatus: '(changes or commits not described)',
      });
      if (outcome === 'answered')
        await expect(handle.result).resolves.toMatchObject({ output: 'done' });
      expect(adapter.removed).toEqual([]);
    },
  );

  it('lets the answer stand when its worktree cannot be removed, and says why', async () => {
    const warnings = recordWarnings();
    const adapter = createAdapter(true);
    adapter.remove = () => {
      throw new Error('resource busy');
    };
    const { handle, inner, releaseInner } = startReleasableJob(adapter);

    inner.resolve({ taskId: 'agent_1', output: 'done' });
    releaseInner();

    await expect(handle.result).resolves.toMatchObject({ output: 'done' });
    await expect(handle.released).resolves.toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining('resource busy')]);
  });

  it('has its removal and the hook of it waited for by the parent session from its answer on', async () => {
    const owner = new BackgroundHooks();
    const events: string[] = [];
    const executor: IHookTypeExecutor = {
      type: 'prompt',
      execute: async (_definition, input): Promise<THookOutcome> => {
        events.push(input.hook_event_name);
        return { outcome: 'allow', source: 'prompt', stdout: '' };
      },
    };
    const { handle, inner, releaseInner } = startReleasableJob(createAdapter(true), {
      hooks: {
        WorktreeRemove: [{ matcher: 'Agent', hooks: [{ type: 'prompt', prompt: 'remove' }] }],
      },
      hookTypeExecutors: [executor],
      trackBackgroundHook: owner.track,
    });

    // A job that still runs is cancelled by whoever ends the session, not waited for.
    await owner.whenSettled();
    inner.resolve({ taskId: 'agent_1', output: 'done' });
    await handle.result;
    const ended = owner.whenSettled().then(() => events.push('session ended'));
    await settlePromises();
    expect(events).toEqual([]);

    releaseInner();
    await ended;
    expect(events).toEqual(['WorktreeRemove', 'session ended']);
  });

  it('says the job is released only once the job it wraps is', async () => {
    const { inner, releaseInner, result, released, order } = startReleasableJob();

    inner.resolve({ taskId: 'agent_1', output: 'done' });
    await result;
    await settlePromises();
    expect(order).toEqual(['result']);

    releaseInner();
    await released;

    expect(order).toEqual(['result', 'released']);
  });

  it.each(['completed', 'failed'])(
    'says a %s job is released after its own result, which comes after the wrapped one',
    async (outcome) => {
      const { inner, releaseInner, released, order } = startReleasableJob();

      if (outcome === 'failed') inner.reject(new Error('the job failed'));
      else inner.resolve({ taskId: 'agent_1', output: 'done' });
      releaseInner();
      await released;

      expect(order).toEqual(['result', 'released']);
    },
  );

  it('hands a follow-up prompt to the job it wraps, as it was sent', async () => {
    const sent: string[] = [];
    const runner = new WorktreeSubagentRunner({
      runner: {
        start: (job: ISubagentJobStart): ISubagentJobHandle => ({
          taskId: job.taskId,
          result: Promise.resolve({ taskId: job.taskId, output: 'done' }),
          cancel: () => Promise.resolve(),
          send: (prompt) => {
            sent.push(prompt);
            return Promise.resolve();
          },
        }),
      },
      worktreeAdapter: createAdapter(true),
      hookTypeExecutors: [],
      trackBackgroundHook: undefined,
    });

    await runner.start(createJob('worktree')).send('and another thing');

    expect(sent).toEqual(['and another thing']);
  });
});

/**
 * What a runner refuses before it starts a job — a sealing projection that cannot hand
 * the child what it needs — must leave nothing behind, and `/fork` isolates in a worktree by default,
 * so those checks run before a worktree is prepared or any worktree hook fires.
 */
describe('WorktreeSubagentRunner runs the inner runner’s preflight first', () => {
  it('before preparing the worktree, then starts the prepared job alone', () => {
    const order: string[] = [];
    const adapter = createAdapter(true);
    const prepare = vi.fn(() => {
      order.push('prepare');
      return TEST_WORKTREE;
    });
    adapter.prepare = prepare;
    const started: unknown[][] = [];
    const inner: ISubagentRunner = {
      preflight(job) {
        order.push(
          `preflight ${job.taskId} ${job.worktree === undefined ? 'unprepared' : 'prepared'}`,
        );
      },
      start(...args: Parameters<ISubagentRunner['start']>) {
        order.push(`start ${args[0].worktree === undefined ? 'unprepared' : 'prepared'}`);
        started.push(args);
        return createCapturedRunner().runner.start(args[0]);
      },
    };

    new WorktreeSubagentRunner({
      runner: inner,
      worktreeAdapter: adapter,
      hookTypeExecutors: [],
      trackBackgroundHook: undefined,
    }).start(createJob('worktree'));

    expect(order).toEqual(['preflight agent_1 unprepared', 'prepare', 'start prepared']);
    expect(started.map((args) => args.length)).toEqual([1]);
  });

  it('prepares no worktree and fires no hook when the preflight refuses the job', async () => {
    const adapter = createAdapter(true);
    const prepare = vi.fn(() => TEST_WORKTREE);
    adapter.prepare = prepare;
    const start = vi.fn();
    const hookCalls: IHookInput[] = [];
    const executor: IHookTypeExecutor = {
      type: 'prompt',
      execute: async (_definition, input): Promise<THookOutcome> => {
        hookCalls.push(input);
        return { outcome: 'allow', source: 'prompt', stdout: '' };
      },
    };
    const inner: ISubagentRunner = {
      preflight() {
        throw new Error('the subagent was not started');
      },
      start,
    };
    const runner = new WorktreeSubagentRunner({
      runner: inner,
      worktreeAdapter: adapter,
      hooks: {
        WorktreeCreate: [{ matcher: 'Agent', hooks: [{ type: 'prompt', prompt: 'create' }] }],
      },
      hookTypeExecutors: [executor],
      trackBackgroundHook: undefined,
    });

    expect(() => runner.start(createJob('worktree'))).toThrow('the subagent was not started');
    expect(prepare).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(hookCalls).toEqual([]);
  });
});
