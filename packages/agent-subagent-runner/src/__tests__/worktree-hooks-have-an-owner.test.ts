/**
 * The runner fires the worktree hooks for the parent session and awaits none of them, so it hands them
 * to the parent's owner of such hooks, which a shutdown of the parent waits for.
 */
import { BackgroundHooks } from '@robota-sdk/agent-core';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';
import { expect, it, vi } from 'vitest';

import { createChildProcessSubagentRunnerFactory } from '../index.js';

import type { IHookTypeExecutor } from '@robota-sdk/agent-core';
import type { IInProcessSubagentRunnerDeps } from '@robota-sdk/agent-framework';

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: () => {
    throw new Error('no child is needed');
  },
}));

it('hands the worktree hooks to the owner the parent session gave', async () => {
  const order: string[] = [];
  let release!: () => void;
  const hold = new Promise<void>((resolve) => (release = resolve));
  const executor: IHookTypeExecutor = {
    type: 'command',
    execute: async (_definition, input) => {
      await hold;
      order.push(`${input.hook_event_name} ended`);
      return { outcome: 'allow', source: 'command', stdout: '' };
    },
  };
  const group = [{ matcher: '', hooks: [{ type: 'command' as const, command: 'noop' }] }];
  const owner = new BackgroundHooks();
  const deps = {
    model: 'test-model',
    host: createTestFrameworkHost(),
    config: {
      defaultTrustLevel: 'moderate',
      currentProvider: 'openai',
      provider: { name: 'openai', model: 'test-model', apiKey: 'test-key' },
      permissions: { allow: [], deny: [] },
      env: {},
      hooks: { WorktreeCreate: group, WorktreeRemove: group },
    },
    context: { agentsMd: '', projectNotesMd: '' },
    tools: [],
    customAgentRegistry: () => ({ name: 'tester', description: 'Tests', systemPrompt: 'Test.' }),
    hookTypeExecutors: [executor],
    trackBackgroundHook: owner.track,
  } as unknown as IInProcessSubagentRunnerDeps;
  const runner = createChildProcessSubagentRunnerFactory({
    workerEntry: { execPath: process.execPath, args: [] },
    worktreeAdapter: {
      prepare: () => ({
        repoRoot: '/repo',
        worktreePath: '/repo-worktree',
        branchName: 'agent/one',
      }),
      isClean: () => true,
      remove: () => undefined,
    },
    providerDefinitions: [
      { type: 'openai', destinationEnvironment: [], createProvider: () => ({}) as never },
    ],
    logSealing: 'plain',
    env: {},
  })(deps);

  expect(() =>
    runner.start({
      taskId: 'agent_1',
      request: {
        permissionPolicy: 'inherit-allowlist',
        agentType: 'tester',
        label: 'Tester',
        parentSessionId: 'session_1',
        mode: 'background',
        depth: 1,
        cwd: process.cwd(),
        prompt: 'go',
        isolation: 'worktree',
      },
    }),
  ).toThrow('no child is needed');

  const settled = owner.whenSettled().then(() => order.push('settled'));
  await new BackgroundHooks().whenSettled();
  order.push('released');
  release();
  await settled;

  expect(order).toEqual(['released', 'WorktreeCreate ended', 'WorktreeRemove ended', 'settled']);
});
