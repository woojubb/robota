/**
 * A self-paced loop whose host admission is closed.
 *
 * A loop's intent is its saved state: a wake the admission refuses must leave that state exactly as
 * it was, so the iteration runs once after the host reopens and never runs for a loop that was
 * stopped or expired while it waited.
 */

import { BackgroundTaskManager } from '@robota-sdk/agent-executor';
import { createScheduledTaskRunner } from '@robota-sdk/agent-executor/node';
import { withHoldReadClaim } from '@robota-sdk/agent-interface/session/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { storeAgentToolDeps } from '../../tools/agent-tool.js';
import { InteractiveSession } from '../interactive-session.js';
import { createActivityGate } from './helpers/activity-gate.js';
import { createSessionStub } from './helpers/session-stub.js';

import type { IAgentToolDeps } from '../../tools/agent-tool.js';
import type { IActivityGate } from './helpers/activity-gate.js';

const testHost = createTestFrameworkHost();

interface ITestRecord {
  id: string;
  sessionLoops?: Array<{ loopId: string; phase: string }>;
}

function setup(gate: IActivityGate, run = vi.fn().mockResolvedValue('done')) {
  const manager = new BackgroundTaskManager({ runners: [createScheduledTaskRunner()] });
  const session = createSessionStub({
    getSessionId: () => 'loop_gated',
    getEventService: () => ({ subscribe: vi.fn(), unsubscribe: vi.fn() }),
    getModelId: () => 'test-model',
    run,
  } as never);
  storeAgentToolDeps(session, { backgroundTaskManager: manager } as unknown as IAgentToolDeps);
  const records = new Map<string, ITestRecord>();
  const store = withHoldReadClaim({
    load: vi.fn((id: string) => {
      const record = records.get(id);
      return record ? { status: 'valid' as const, record } : { status: 'missing' as const };
    }),
    save: vi.fn((record: ITestRecord) => {
      records.set(record.id, record);
    }),
    list: vi.fn(() => []),
    delete: vi.fn(),
  });
  const interactive = new InteractiveSession({
    host: testHost,
    session,
    sessionStore: store as never,
    cwd: '/workspace',
    sessionActivity: gate,
  });
  return { interactive, manager, run, records };
}

/** Creates a loop, lets its first iteration run, and refuses the wake that comes due after it. */
async function refuseTheWaitingWake(
  interactive: InteractiveSession,
  manager: BackgroundTaskManager,
  gate: IActivityGate,
) {
  const timer = () =>
    manager.list().find((task) => task.metadata?.['sessionLoopSelfPaced'] === true);
  await interactive.createSelfPacedLoop('check while the owner is away');
  await vi.waitFor(() => expect(timer()?.status).toBe('sleeping'));
  const waiting = interactive.listSelfPacedLoops()[0];
  const scheduled = timer();
  if (waiting?.nextAllowedAt === undefined || scheduled === undefined) {
    throw new Error('Expected a scheduled wake');
  }
  gate.close();
  vi.setSystemTime(Date.parse(waiting.nextAllowedAt) + 1);
  expect(interactive.requestWakeup(waiting.instruction, scheduled.id)).toBe(true);
  await vi.advanceTimersByTimeAsync(3_500);
  expect(gate.refused).toBeGreaterThanOrEqual(3);
  expect(interactive.listSelfPacedLoops()[0]).toEqual(waiting);
  return { ...waiting, nextAllowedAt: waiting.nextAllowedAt };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('creating a loop while the host admission is closed', () => {
  it('fails before any loop state is saved or iteration starts', async () => {
    const gate = createActivityGate();
    const { interactive, run, records } = setup(gate);
    try {
      await interactive.whenInitialized();
      gate.close();
      await expect(interactive.createSelfPacedLoop('check the build')).rejects.toThrow(
        /paused for maintenance/i,
      );
      expect(interactive.listSelfPacedLoops()).toEqual([]);
      expect(records.get('loop_gated')?.sessionLoops ?? []).toEqual([]);
      expect(run).not.toHaveBeenCalled();
      expect(gate.active).toBe(0);
    } finally {
      await interactive.shutdown();
    }
  });
});

describe('the permit an iteration holds', () => {
  it('lasts until the iteration has committed its next wait and armed the timer', async () => {
    vi.useFakeTimers();
    const phasesAtRelease: Array<string | undefined> = [];
    let currentPhase: () => string | undefined = () => undefined;
    const gate = createActivityGate(true, () => phasesAtRelease.push(currentPhase()));
    const { interactive, manager } = setup(gate);
    currentPhase = () => interactive.listSelfPacedLoops()[0]?.phase;
    try {
      await interactive.createSelfPacedLoop('check the build');
      await vi.waitFor(() => expect(gate.active).toBe(0));

      expect(phasesAtRelease).toEqual(['waiting']);
      expect(
        manager.list().filter((task) => task.metadata?.['sessionLoopSelfPaced'] === true),
      ).toHaveLength(1);
    } finally {
      await interactive.shutdown();
    }
  });
});

describe('a loop wake the host admission refuses', () => {
  it('leaves the loop waiting exactly as it was and runs the iteration once after reopening', async () => {
    vi.useFakeTimers();
    const gate = createActivityGate();
    const { interactive, manager, run, records } = setup(gate);
    try {
      const waiting = await refuseTheWaitingWake(interactive, manager, gate);
      expect(records.get('loop_gated')?.sessionLoops?.[0]).toEqual(waiting);
      expect(run).toHaveBeenCalledOnce();

      gate.reopen();
      await vi.advanceTimersByTimeAsync(1_100);
      expect(run).toHaveBeenCalledTimes(2);
      await vi.waitFor(() => expect(gate.active).toBe(0));
      // Two iterations with no decision between them: the loop ends, as it does without a gate.
      expect(interactive.listSelfPacedLoops()[0]?.phase).toBe('stopped');
      expect(gate.doubleReleases).toBe(0);
    } finally {
      await interactive.shutdown();
    }
  });

  it.each(['stopped', 'expired'])(
    'does not run the iteration of a loop that was %s meanwhile',
    async (outcome) => {
      vi.useFakeTimers();
      const gate = createActivityGate();
      const { interactive, manager, run, records } = setup(gate);
      try {
        const waiting = await refuseTheWaitingWake(interactive, manager, gate);
        if (outcome === 'stopped') await interactive.stopSelfPacedLoop(waiting.loopId);
        else vi.setSystemTime(Date.parse(waiting.expiresAt));
        gate.reopen();
        await vi.advanceTimersByTimeAsync(3_000);

        expect(run).toHaveBeenCalledOnce();
        if (outcome === 'stopped') {
          expect(interactive.listSelfPacedLoops()[0]?.phase).toBe('stopped');
          expect(records.get('loop_gated')?.sessionLoops?.[0]?.phase).toBe('stopped');
        }
        expect(gate.active).toBe(0);
      } finally {
        await interactive.shutdown();
      }
    },
  );
});
