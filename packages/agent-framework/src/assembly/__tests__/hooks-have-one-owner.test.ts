/**
 * The hooks around a subagent are fired by the runtime and by the runner, and those of the subagent by
 * a session of its own. None is awaited where it is fired. The parent session follows all of them, so
 * its `shutdown()` is over only after them.
 *
 * A hook here ends only when the test releases it. That the shutdown still waits for it is shown by
 * order: the shutdown of a session that holds nothing is asked for later and goes all the way first.
 */
import { FunctionTool } from '@robota-sdk/agent-core';
import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { createWorktreeSubagentRunner } from '@robota-sdk/agent-executor';
import { describe, expect, it } from 'vitest';

import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { createInProcessSubagentRunner } from '../../subagents/in-process-subagent-runner.js';
import { retrieveAgentToolDeps } from '../../tools/agent-tool.js';
import { createSession } from '../create-session.js';

import type { ICreateSessionOptions } from '../create-session-types.js';
import type { IHookTypeExecutor, THookEvent } from '@robota-sdk/agent-core';
import type { TScriptedTurn } from '@robota-sdk/agent-core/testing';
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

interface IParentOptions {
  readonly event: THookEvent;
  /** What the `event` hook does before it ends. */
  readonly hook: () => Promise<void>;
  readonly turns: readonly TScriptedTurn[];
  readonly tools?: ICreateSessionOptions['additionalTools'];
}

/** A parent session with a subagent at work, which runs `turns` unless it is given a worktree. */
async function parentWithSubagent({ event, hook, turns, tools }: IParentOptions) {
  const inWorktree = event === 'WorktreeCreate' || event === 'WorktreeRemove';
  const executor: IHookTypeExecutor = {
    type: 'command',
    execute: async () => {
      await hook();
      return { outcome: 'allow', source: 'command', stdout: '' };
    },
  };
  const { session } = await createSession({
    cwd: '/tmp/project',
    host: createTestFrameworkHost({ createHookExecutors: () => [executor] }),
    config: {
      defaultTrustLevel: 'safe',
      provider: { name: 'test', model: 'test-model', apiKey: undefined },
      permissions: { allow: ['Held'], deny: [] },
      env: {},
      hooks: { [event]: [{ matcher: '', hooks: [{ type: 'command', command: 'noop' }] }] },
    },
    context: { agentsMd: '', projectNotesMd: '' },
    terminal,
    provider: createScriptedProvider(turns).provider,
    ...(tools !== undefined ? { additionalTools: tools } : {}),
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
  return { session, tasks, taskId: task.id };
}

/** A parent session whose subagent has answered, with an `event` hook that waits for `hold`. */
async function afterASubagent(event: THookEvent, order: string[], hold: Promise<void>) {
  const { session, tasks, taskId } = await parentWithSubagent({
    event,
    hook: async () => {
      await hold;
      order.push(`${event} ended`);
    },
    turns: [{ text: 'done' }],
  });
  await expect(tasks.wait(taskId)).resolves.toMatchObject({ output: 'done' });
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

  it('is over only after the hooks a cancelled subagent fires as its run ends', async () => {
    const order: string[] = [];
    let running!: () => void;
    const isRunning = new Promise<void>((resolve) => (running = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const held = new FunctionTool(
      { name: 'Held', description: 'Held', parameters: { type: 'object', properties: {} } },
      async () => {
        running();
        await released;
        return 'held';
      },
    );
    const { session, tasks } = await parentWithSubagent({
      event: 'StopFailure',
      hook: async () => void order.push('StopFailure ended'),
      turns: [{ toolCalls: [{ name: 'Held', args: {} }] }],
      tools: [held],
    });
    const unheld = await afterASubagent('StopFailure', [], Promise.resolve());
    await isRunning;

    // As a host does it: the background tasks first, then the session.
    await tasks.shutdown();
    const down = session.shutdown().then(() => order.push('shut down'));
    await unheld.shutdown();
    order.push('released');
    release();
    await down;

    expect(order).toEqual(['released', 'StopFailure ended', 'shut down']);
  });
});
