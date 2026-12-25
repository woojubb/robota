/**
 * The hooks around a subagent are fired by the runtime and by the runner, and those of the subagent by
 * a session of its own. None is awaited where it is fired. The parent session follows all of them, so
 * its `shutdown()` is over only after them.
 *
 * A hook here ends only when the test releases it. That the shutdown still waits for it is shown by
 * order: the shutdown of a session that holds nothing is asked for later and goes all the way first.
 */
import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { createWorktreeSubagentRunner } from '@robota-sdk/agent-executor';
import { describe, expect, it } from 'vitest';

import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { createInProcessSubagentRunner } from '../../subagents/in-process-subagent-runner.js';
import { retrieveAgentToolDeps } from '../../tools/agent-tool.js';
import { createSession } from '../create-session.js';

import type { ICreateSessionOptions } from '../create-session-types.js';
import type { IHookTypeExecutor, THookEvent } from '@robota-sdk/agent-core';
import type { ISubagentRunner } from '@robota-sdk/agent-executor';

const terminal: ICreateSessionOptions['terminal'] = {
  write: () => undefined,
  writeLine: () => undefined,
  writeMarkdown: () => undefined,
  writeError: () => undefined,
  prompt: async () => '',
  select: async () => 0,
  spinner: () => ({ stop: () => undefined, update: () => undefined }),
};

/** Runs nothing: a job in a worktree needs a runner in another process, which the hooks do not. */
const answersAtOnce: ISubagentRunner = {
  start: ({ taskId }) => ({
    taskId,
    result: Promise.resolve({ taskId, output: 'done' }),
    cancel: () => Promise.resolve(),
    send: () => Promise.resolve(),
  }),
};

/** A parent session one subagent of which has run, with an `event` hook that waits for `hold`. */
async function afterASubagent(event: THookEvent, order: string[], hold: Promise<void>) {
  const inWorktree = event === 'WorktreeCreate' || event === 'WorktreeRemove';
  const executor: IHookTypeExecutor = {
    type: 'command',
    execute: async () => {
      await hold;
      order.push(`${event} ended`);
      return { outcome: 'allow', source: 'command', stdout: '' };
    },
  };
  const { session } = await createSession({
    cwd: '/tmp/project',
    host: createTestFrameworkHost({ createHookExecutors: () => [executor] }),
    config: {
      defaultTrustLevel: 'safe',
      provider: { name: 'test', model: 'test-model', apiKey: undefined },
      permissions: { allow: [], deny: [] },
      env: {},
      hooks: { [event]: [{ matcher: '', hooks: [{ type: 'command', command: 'noop' }] }] },
    },
    context: { agentsMd: '', projectNotesMd: '' },
    terminal,
    provider: createScriptedProvider([{ text: 'done' }]).provider,
    defaultTools: [],
    enableAgentRuntime: true,
    subagentRunnerFactory: (deps) =>
      createWorktreeSubagentRunner({
        runner: inWorktree ? answersAtOnce : createInProcessSubagentRunner(deps),
        worktreeAdapter: {
          prepare: () => ({
            repoRoot: '/tmp/project',
            worktreePath: '/tmp/project-worktree',
            branchName: 'agent/one',
          }),
          isClean: () => true,
          remove: () => undefined,
        },
        hooks: deps.config.hooks,
        hookTypeExecutors: deps.hookTypeExecutors ?? [],
        trackBackgroundHook: deps.trackBackgroundHook,
      }),
  });
  const tasks = retrieveAgentToolDeps(session)?.backgroundTaskManager;
  if (tasks === undefined) throw new Error('The session has no background tasks.');
  const task = await tasks.spawn({
    kind: 'agent',
    label: 'one',
    agentType: 'general-purpose',
    prompt: 'go',
    parentSessionId: session.getSessionId(),
    mode: 'foreground',
    depth: 1,
    cwd: '/tmp/project',
    permissionPolicy: 'inherit-allowlist',
    ...(inWorktree ? { isolation: 'worktree' as const } : {}),
  });
  await expect(tasks.wait(task.id)).resolves.toMatchObject({ output: 'done' });
  return session;
}

describe('a shutdown of the parent session', () => {
  it.each<THookEvent>([
    // Fired by the runtime.
    'SubagentStart',
    'SubagentStop',
    // Fired by the runner.
    'WorktreeCreate',
    'WorktreeRemove',
    // Fired by the session of the subagent.
    'PostModelCall',
  ])('is over only after a %s hook that still runs', async (event) => {
    const order: string[] = [];
    let release!: () => void;
    const session = await afterASubagent(event, order, new Promise((done) => (release = done)));
    const unheld = await afterASubagent(event, [], Promise.resolve());

    const down = session.shutdown().then(() => order.push('shut down'));
    await unheld.shutdown();
    order.push('released');
    release();
    await down;

    expect(order).toEqual(['released', `${event} ended`, 'shut down']);
  });
});
