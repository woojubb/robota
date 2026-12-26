import { afterEach, describe, expect, it, vi } from 'vitest';

import { SubagentManager } from '../../subagents/subagent-manager.js';
import { BackgroundTaskManager } from '../background-task-manager.js';

import type {
  IBackgroundTaskRunner,
  TBackgroundTaskKind,
  TBackgroundTaskRequest,
} from '../types.js';

const NO_TIMER_HOLDS = [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31];
const TEN_DAYS_MS = 10 * 24 * 60 * 60 * 1000;

/** A runner whose tasks run until they are cancelled. */
function endlessRunner<K extends TBackgroundTaskKind>(kind: K): IBackgroundTaskRunner {
  return {
    kind,
    start: ({ taskId }: { taskId: string }) => ({
      taskId,
      result: new Promise<never>(() => undefined),
      cancel: () => Promise.resolve(),
    }),
  } as unknown as IBackgroundTaskRunner;
}

const BASE = {
  label: 'work',
  mode: 'background' as const,
  parentSessionId: 'session_1',
  depth: 0,
  cwd: '/workspace',
};

const REQUESTS = {
  agent: {
    ...BASE,
    kind: 'agent',
    agentType: 'general-purpose',
    prompt: 'work',
    permissionPolicy: 'inherit-allowlist',
  },
  process: { ...BASE, kind: 'process', command: 'work' },
  scheduled: { ...BASE, kind: 'scheduled', cronExpression: '0 0 * * *', command: 'work' },
  'tool-invocation': {
    ...BASE,
    kind: 'tool-invocation',
    toolName: 'work',
    adoptionToken: 'token_1',
    provenanceOwner: 'mcp',
    serverId: 'server_1',
    sourceName: 'server',
    permissionMode: 'default',
  },
} satisfies { [K in TBackgroundTaskKind]: Extract<TBackgroundTaskRequest, { kind: K }> };

const ENFORCED = [
  ['agent', 'idleTimeoutMs'],
  ['agent', 'timeoutMs'],
  ['agent', 'maxRuntimeMs'],
  ['process', 'timeoutMs'],
  ['scheduled', 'timeoutMs'],
] as const;

describe('time limits of background tasks', () => {
  afterEach(() => void vi.useRealTimers());

  describe.each(['agentIdleTimeoutMs', 'agentMaxRuntimeMs'] as const)('%s', (option) => {
    it.each(NO_TIMER_HOLDS)('is refused by name when the manager is made with %s', (ms) => {
      const refusal = new RegExp(`\\b${option} must be`);
      expect(() => new BackgroundTaskManager({ runners: [], [option]: ms })).toThrow(refusal);
      const runner = { start: vi.fn() };
      expect(() => new SubagentManager({ runner, [option]: ms })).toThrow(refusal);
    });
  });

  describe.each(ENFORCED)('of an %s request: %s', (kind, option) => {
    it.each(NO_TIMER_HOLDS)('of %s is refused by name before there is a task', async (ms) => {
      const eventSink = vi.fn();
      const manager = new BackgroundTaskManager({ runners: [endlessRunner(kind)], eventSink });

      await expect(manager.spawn({ ...REQUESTS[kind], [option]: ms })).rejects.toMatchObject({
        category: 'validation',
        message: expect.stringMatching(new RegExp(`\\b${option} must be`)),
      });
      expect(manager.list()).toEqual([]);
      expect(eventSink).not.toHaveBeenCalled();
    });

    it('of zero is taken', async () => {
      const manager = new BackgroundTaskManager({ runners: [endlessRunner(kind)] });
      const task = await manager.spawn({ ...REQUESTS[kind], [option]: 0 });
      expect(task.status).toBe('running');
      await manager.shutdown();
    });
  });

  it('an agent is not bounded by limits of zero, the manager’s or its own', async () => {
    vi.useFakeTimers();
    const unbounded = new BackgroundTaskManager({
      runners: [endlessRunner('agent')],
      agentIdleTimeoutMs: 0,
      agentMaxRuntimeMs: 0,
    });
    const bounded = new BackgroundTaskManager({
      runners: [endlessRunner('agent')],
      agentIdleTimeoutMs: 100,
      agentMaxRuntimeMs: 100,
    });
    const byDefault = await unbounded.spawn(REQUESTS.agent);
    const byRequest = await bounded.spawn({
      ...REQUESTS.agent,
      idleTimeoutMs: 0,
      maxRuntimeMs: 0,
    });

    await vi.advanceTimersByTimeAsync(TEN_DAYS_MS);

    expect(unbounded.get(byDefault.id)?.status).toBe('running');
    expect(bounded.get(byRequest.id)?.status).toBe('running');
  });

  // Nothing here enforces what is left of the call's budget, and it can be spent at the handover.
  it('takes over a tool call whose budget is spent', async () => {
    const manager = new BackgroundTaskManager({ runners: [endlessRunner('tool-invocation')] });
    const task = await manager.spawn({ ...REQUESTS['tool-invocation'], maxRuntimeMs: -5 });
    expect(manager.get(task.id)?.status).toBe('running');
  });
});
