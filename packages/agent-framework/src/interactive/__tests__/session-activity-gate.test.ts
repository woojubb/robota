/**
 * The host admission an InteractiveSession starts its work through.
 *
 * With one, every start of model work holds a permit from before it starts until it has fully
 * settled, and a host that refuses permits is certain nothing new starts. A user-visible start then
 * fails with a clear error; one the session starts on its own leaves what it stands for untouched
 * and runs after the host reopens.
 */

import { withHoldReadClaim } from '@robota-sdk/agent-interface/session/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { InteractiveSession } from '../interactive-session.js';
import { createActivityGate } from './helpers/activity-gate.js';
import { createSessionStub } from './helpers/session-stub.js';

import type {
  IInteractiveSessionRecord,
  IInteractiveSessionStore,
} from '@robota-sdk/agent-interface/session';
import type { IActivityGate } from './helpers/activity-gate.js';

const testHost = createTestFrameworkHost();
const PAUSED = /paused for maintenance/i;

interface IDeferred {
  promise: Promise<string>;
  resolve(value?: string): void;
  reject(error: Error): void;
}

function deferred(): IDeferred {
  let resolve!: (value: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve: (value = 'done') => resolve(value), reject };
}

function build(
  gate: IActivityGate,
  run: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue('done'),
  stub: { assertInputAllowed?: () => void } = {},
) {
  const records = new Map<string, IInteractiveSessionRecord>();
  const store = withHoldReadClaim<
    Pick<IInteractiveSessionStore, 'load' | 'save' | 'list' | 'delete'>
  >({
    load: (id) => {
      const record = records.get(id);
      return record === undefined ? { status: 'missing' } : { status: 'valid', record };
    },
    save: (record) => {
      gate.trace.push('save');
      records.set(record.id, structuredClone(record));
    },
    list: () => [],
    delete: (id) => {
      records.delete(id);
    },
  });
  const session = new InteractiveSession({
    host: testHost,
    cwd: process.cwd(),
    session: createSessionStub({
      getSessionId: () => 'gated_session',
      getModelId: () => 'test-model',
      isRunning: () => false,
      getPendingExecution: () => undefined,
      getEventService: () => ({ subscribe: vi.fn(), unsubscribe: vi.fn() }),
      run,
      ...stub,
    } as never),
    sessionStore: store,
    sessionActivity: gate,
  });
  return { session, run, records };
}

const sessions: InteractiveSession[] = [];
function track(session: InteractiveSession): InteractiveSession {
  sessions.push(session);
  return session;
}

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.shutdown().catch(() => undefined)));
});

describe('a session whose host admission is closed', () => {
  it('refuses every start a person or client asks for, and starts no model work', async () => {
    const gate = createActivityGate();
    const { session, run } = build(gate);
    track(session);
    await session.whenInitialized();
    gate.close();

    await expect(session.submit('hello')).rejects.toThrow(PAUSED);
    await expect(session.invokeRuntimeTool('anything', {})).rejects.toThrow(PAUSED);
    await expect(session.executeCommand('anything', '')).rejects.toThrow(PAUSED);
    await expect(session.setGoal('an objective')).rejects.toThrow(PAUSED);

    expect(run).not.toHaveBeenCalled();
    expect(session.getGoalState()).toBeNull();
    expect(gate.entered).toBe(0);
    expect(gate.active).toBe(0);
  });

  it('lets a command a model runs through, since the turn running it already holds a permit', async () => {
    const gate = createActivityGate();
    const { session } = build(gate);
    track(session);
    await session.whenInitialized();
    gate.close();

    await expect(session.executeCommand('anything', '', 'model')).resolves.toBeNull();
    expect(gate.refused).toBe(0);
  });
});

describe('the permit a turn holds', () => {
  it('lasts from submission until the last save of the turn has been written', async () => {
    const gate = createActivityGate();
    const { session, run, records } = build(gate);
    track(session);
    await session.whenInitialized();
    gate.trace.length = 0;

    const turn = await session.submit('hello');
    await turn.completed;
    await vi.waitFor(() => expect(gate.active).toBe(0));

    expect(run).toHaveBeenCalledOnce();
    expect(gate.trace[0]).toBe('enter');
    expect(gate.trace.at(-1)).toBe('release');
    expect(gate.trace.slice(1, -1).every((step) => step === 'save')).toBe(true);
    expect(gate.trace.filter((step) => step === 'save').length).toBeGreaterThan(0);
    expect(records.get('gated_session')?.messages).toBeDefined();
    expect(gate.entered).toBe(1);
    expect(gate.doubleReleases).toBe(0);
  });

  it('is held by a queued turn until it runs, and by none that was dropped or cancelled', async () => {
    const gate = createActivityGate();
    const firstRun = deferred();
    const run = vi.fn().mockReturnValueOnce(firstRun.promise).mockResolvedValue('done');
    const { session } = build(gate, run);
    track(session);
    await session.whenInitialized();

    const first = session.submit('first');
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(gate.active).toBe(1);

    // Input from one driver coalesces on the queue: the second is dropped when the third arrives.
    const second = await session.submit('second');
    expect(gate.active).toBe(2);
    const abort = new AbortController();
    const third = await session.submit('third', undefined, undefined, { signal: abort.signal });
    await expect(second.completed).rejects.toBeDefined();
    expect(gate.active).toBe(2);

    abort.abort();
    await expect(third.completed).rejects.toMatchObject({ reason: 'cancelled' });
    expect(gate.active).toBe(1);

    const fourth = await session.submit('fourth');
    expect(gate.active).toBe(2);
    firstRun.resolve();
    await (
      await first
    ).completed;
    await expect(fourth.completed).resolves.toBeDefined();
    await vi.waitFor(() => expect(gate.active).toBe(0));
    expect(run).toHaveBeenCalledTimes(2);
    expect(gate.entered).toBe(4);
    expect(gate.doubleReleases).toBe(0);
  });

  it('is released when the turn fails or is refused before it starts', async () => {
    const gate = createActivityGate();
    let refuseInput = false;
    const run = vi.fn().mockRejectedValueOnce(new Error('the provider failed'));
    const { session } = build(gate, run, {
      assertInputAllowed: () => {
        if (refuseInput) throw new Error('input is not allowed');
      },
    });
    track(session);
    await session.whenInitialized();

    const failed = await session.submit('this one fails');
    await expect(failed.completed).rejects.toThrow('the provider failed');
    await vi.waitFor(() => expect(gate.active).toBe(0));

    refuseInput = true;
    await expect(session.submit('this one is refused')).rejects.toThrow('input is not allowed');
    expect(gate.active).toBe(0);
    expect(run).toHaveBeenCalledOnce();
    expect(gate.entered).toBe(2);
    expect(gate.doubleReleases).toBe(0);
  });

  it('is released once when the session shuts down during a turn, queued turn included', async () => {
    const gate = createActivityGate();
    const running = deferred();
    const run = vi.fn().mockReturnValue(running.promise);
    const { session } = build(gate, run);
    track(session);
    await session.whenInitialized();

    const first = session.submit('first');
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    const queued = await session.submit('queued');
    expect(gate.active).toBe(2);

    const shutdown = session.shutdown();
    await expect(queued.completed).rejects.toBeDefined();
    running.resolve();
    await first.catch(() => undefined);
    await shutdown;

    await vi.waitFor(() => expect(gate.active).toBe(0));
    expect(gate.doubleReleases).toBe(0);
    expect(gate.entered).toBe(2);
    expect(run).toHaveBeenCalledOnce();
  });
});

describe('a wake the host admission refuses', () => {
  it('is held, not run or lost, and runs once after the host reopens', async () => {
    vi.useFakeTimers();
    const gate = createActivityGate();
    const { session, run } = build(gate);
    track(session);
    await session.whenInitialized();
    gate.close();

    expect(session.requestWakeup('check the queue', 'task_a')).toBe(true);
    // The same wake while it is held is the one already waiting.
    expect(session.requestWakeup('check the queue', 'task_a')).toBe(false);
    await vi.advanceTimersByTimeAsync(3_500);
    expect(run).not.toHaveBeenCalled();
    expect(gate.refused).toBeGreaterThanOrEqual(3);

    gate.reopen();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(run).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(gate.active).toBe(0));
    expect(gate.entered).toBe(1);
    expect(gate.doubleReleases).toBe(0);

    // Held no more: the next wake for the task is admitted as any other.
    expect(session.requestWakeup('check the queue', 'task_a')).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('is dropped, not run, when the session shuts down while it waits', async () => {
    vi.useFakeTimers();
    const gate = createActivityGate();
    const { session, run } = build(gate);
    track(session);
    await session.whenInitialized();
    gate.close();

    expect(session.requestWakeup('check the queue', 'task_a')).toBe(true);
    await session.shutdown();
    gate.reopen();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).not.toHaveBeenCalled();
    expect(gate.entered).toBe(0);
  });
});

describe('a goal iteration the host admission refuses', () => {
  it('keeps the goal active and runs the same iteration once after the host reopens', async () => {
    vi.useFakeTimers();
    const gate = createActivityGate();
    const { session, run, records } = build(gate);
    track(session);
    await session.whenInitialized();

    const goal = await session.setGoal('write the file', { maxIterations: 1 });
    gate.close();
    await vi.advanceTimersByTimeAsync(3_500);
    expect(run).not.toHaveBeenCalled();
    expect(session.getGoalState()).toMatchObject({ id: goal.id, status: 'active', iterations: 0 });
    expect(records.get('gated_session')?.goal).toMatchObject({ id: goal.id, status: 'active' });

    gate.reopen();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(run).toHaveBeenCalledOnce();
    expect(session.getGoalState()).toMatchObject({ id: goal.id, status: 'stopped', iterations: 1 });
    await vi.waitFor(() => expect(gate.active).toBe(0));
    expect(gate.doubleReleases).toBe(0);
  });

  it('does not run an iteration of a goal that was cancelled while it waited', async () => {
    vi.useFakeTimers();
    const gate = createActivityGate();
    const { session, run } = build(gate);
    track(session);
    await session.whenInitialized();

    await session.setGoal('cancelled objective', { maxIterations: 1 });
    gate.close();
    await vi.advanceTimersByTimeAsync(10);
    session.cancelGoal();
    gate.reopen();
    await vi.advanceTimersByTimeAsync(3_000);

    expect(run).not.toHaveBeenCalled();
    expect(gate.entered).toBe(1);
  });

  it('does not run an iteration of a goal that was replaced while it waited', async () => {
    vi.useFakeTimers();
    const gate = createActivityGate();
    const { session, run } = build(gate);
    track(session);
    await session.whenInitialized();

    await session.setGoal('replaced objective', { maxIterations: 1 });
    gate.close();
    await vi.advanceTimersByTimeAsync(10);
    gate.reopen();
    await session.setGoal('replacing objective', { maxIterations: 1 });
    await vi.advanceTimersByTimeAsync(3_000);

    expect(run).toHaveBeenCalledOnce();
    expect(String(run.mock.calls[0]?.[0])).toContain('replacing objective');
  });
});
