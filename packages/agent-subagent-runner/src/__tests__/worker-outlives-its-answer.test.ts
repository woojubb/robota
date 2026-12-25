/**
 * A child-process job answers as soon as it can, while the hooks of its session may still run. Its
 * process goes only once they have ended, and the worktree it works in only once the process has gone.
 *
 * The child is the real worker entry, its working directory a real one, and the test holds the hooks.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';
import { afterEach, expect, it, vi } from 'vitest';

import { createChildProcessSubagentRunnerFactory } from '../index.js';
import { followFixtureSteps } from './fixture-steps.js';
import { removeAfterChildren, spawnedChildren, temporaryDirectory } from './spawned-children.js';
import { sourceWorkerEntry } from './worker-source-entry.js';

import type { IInProcessSubagentRunnerDeps } from '@robota-sdk/agent-framework';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const { trackSpawned } = await import('./spawned-children.js');
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) => trackSpawned(actual.spawn(...args)),
  };
});

/** Longer than any case may take: no signal ends a cancelled worker that is still leaving. */
const NO_SIGNAL_MS = 3_600_000;

afterEach(removeAfterChildren);

interface IJobOptions {
  /** The session hook of the worker that waits for {@link startIsolatedJob}'s `release`. */
  readonly hook?: string;
  readonly environment?: Record<string, string>;
  readonly deps?: Partial<IInProcessSubagentRunnerDeps>;
}

/** A job of a real worker in a worktree of its own. */
function startIsolatedJob({ hook, environment = {}, deps = {} }: IJobOptions) {
  const directory = temporaryDirectory('worker-hooks-');
  const worktree = join(temporaryDirectory('worker-worktree-'), 'tree');
  const processWasGone: boolean[] = [];
  const parent = {
    model: 'test-model',
    host: createTestFrameworkHost(),
    config: {
      defaultTrustLevel: 'moderate',
      currentProvider: 'openai',
      provider: { name: 'openai', model: 'test-model', apiKey: 'test-key' },
      permissions: { allow: [], deny: [] },
      env: {},
      ...(hook !== undefined
        ? { hooks: { [hook]: [{ matcher: '', hooks: [{ type: 'command', command: 'noop' }] }] } }
        : {}),
    },
    context: { agentsMd: '', projectNotesMd: '' },
    tools: [],
    customAgentRegistry: () => ({ name: 'tester', description: 'Tests', systemPrompt: 'Test.' }),
    hookTypeExecutors: [],
    ...deps,
  } as unknown as IInProcessSubagentRunnerDeps;
  const { steps, emit, reached } = followFixtureSteps();
  const handle = createChildProcessSubagentRunnerFactory({
    logSealing: 'plain',
    workerEntry: sourceWorkerEntry('hooks-worker-entry.mjs'),
    env: { HOOKS_FIXTURE_DIR: directory, ...environment },
    killGraceMs: NO_SIGNAL_MS,
    providerDefinitions: [
      { type: 'openai', destinationEnvironment: [], createProvider: () => ({}) as never },
    ],
    worktreeAdapter: {
      prepare: () => {
        mkdirSync(worktree);
        return { repoRoot: directory, worktreePath: worktree, branchName: 'agent/one' };
      },
      isClean: () => true,
      remove: () => {
        const [child] = spawnedChildren();
        processWasGone.push(child?.exitCode !== null || child.signalCode !== null);
        rmSync(worktree, { recursive: true });
      },
    },
  })(parent).start({
    taskId: 'agent_1',
    request: {
      permissionPolicy: 'inherit-allowlist',
      agentType: 'tester',
      label: 'Tester',
      parentSessionId: 'session_1',
      mode: 'background',
      depth: 1,
      cwd: directory,
      prompt: 'go',
      isolation: 'worktree',
    },
  });
  const [child] = spawnedChildren();
  if (child === undefined) throw new Error('The job started no child.');
  // The steps are read from the child itself: the job stops listening once it has its result.
  child.on(
    'message',
    (message: { type: string; toolName: string; toolArgs?: { step: unknown } }) => {
      if (message.type !== 'tool_start') return;
      emit({
        type: 'background_task_tool_start',
        toolName: message.toolName,
        firstArg: JSON.stringify(message.toolArgs?.step),
      });
    },
  );
  return {
    handle,
    child,
    worktree,
    processWasGone,
    steps,
    /** Resolves once the worker has taken `step`; rejects when it is gone without it. */
    reached: (step: Parameters<typeof reached>[0]): Promise<void> =>
      Promise.race([
        reached(step),
        new Promise<never>((_resolve, reject) => {
          child.once('exit', () =>
            reject(new Error(`The worker left before ${JSON.stringify(step)}.`)),
          );
        }),
      ]),
    release: (event: string) => writeFileSync(join(directory, `gate-${event}`), ''),
    ended: (event: string): boolean => existsSync(join(directory, `${event}-ended`)),
  };
}

it('answers while its Stop hook runs, and leaves its worktree only after the hook', async () => {
  const job = startIsolatedJob({ hook: 'Stop' });

  await expect(job.handle.result).resolves.toMatchObject({
    output: 'done',
    metadata: { worktreeDecision: 'remove' },
  });
  await job.reached({ hook: 'Stop', phase: 'start' });
  expect(job.ended('Stop')).toBe(false);
  expect(existsSync(job.worktree)).toBe(true);

  job.release('Stop');
  await job.handle.released;

  expect(job.ended('Stop')).toBe(true);
  expect(job.child.exitCode).toBe(0);
  expect(job.processWasGone).toEqual([true]);
  expect(existsSync(job.worktree)).toBe(false);
});

it('runs the hooks of its session to their end when it is cancelled', async () => {
  const job = startIsolatedJob({
    hook: 'SessionEnd',
    environment: { HOOKS_FIXTURE_HOLD_TURN: '1' },
  });
  const refused = expect(job.handle.result).rejects.toThrow('no longer needed');
  await job.reached({ turn: 'held' });

  const cancelled = job.handle.cancel('no longer needed');
  await refused;
  await job.reached({ hook: 'SessionEnd', phase: 'start' });
  expect(existsSync(job.worktree)).toBe(true);

  job.release('SessionEnd');
  await cancelled;
  await job.handle.released;

  expect(job.ended('SessionEnd')).toBe(true);
  expect(job.processWasGone).toEqual([true]);
  expect(existsSync(job.worktree)).toBe(false);
});

it('keeps the worktree of a job refused after the spawn until its process has gone', async () => {
  const job = startIsolatedJob({ deps: { customAgentRegistry: () => undefined } });

  await expect(job.handle.result).rejects.toThrow('Unknown agent type: tester');
  await job.handle.released;

  expect(job.processWasGone).toEqual([true]);
  expect(existsSync(job.worktree)).toBe(false);
});
