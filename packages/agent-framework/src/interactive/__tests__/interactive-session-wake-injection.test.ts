/**
 * A background wake event re-enters the agent loop as a non-user turn.
 * A scheduled task carrying an `agentInstruction` fires `background_task_waking`; the session
 * injects an `agent-wakeup` turn via the execution controller's pending queue, coalescing
 * duplicate wakes by task id.
 */

import { BackgroundTaskManager } from '@robota-sdk/agent-executor';
import { describe, expect, it } from 'vitest';

import { storeAgentToolDeps } from '../../tools/agent-tool.js';
import { InteractiveSession } from '../interactive-session.js';

import type {
  IBackgroundTaskHandle,
  IBackgroundTaskRunner,
  IBackgroundTaskStart,
} from '@robota-sdk/agent-executor';
import type { SessionExecutionController } from '../interactive-session-execution-controller.js';
import type { IAgentToolDeps } from '../../tools/agent-tool.js';
import type { Session } from '@robota-sdk/agent-session';
import type { IScheduledBackgroundTaskRequest } from '@robota-sdk/agent-interface/execution';
import { createSessionStub as createSharedSessionStub } from './helpers/session-stub.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';

const testHost = createTestFrameworkHost();

function createSessionStub(): Session {
  // Through the shared helper, with the two members this file's cases actually need: a session id
  // the wake requests name, and an event service the tracker subscribes to. The local copy differed
  // from the helper by exactly those two and by a `shutdown` stub that returned a TURN HANDLE, which
  // `Session.shutdown` does not — the disagreement the helper exists to stop. Review pointed out
  // that leaving this file behind made the helper a fourth copy rather than one fewer, which is the
  // sentence in its own docstring.
  return createSharedSessionStub({
    getSessionId: () => 'session_parent',
    getEventService: () => ({ subscribe: () => {}, unsubscribe: () => {} }),
  } as unknown as Partial<Session>);
}

interface IFakeScheduled {
  runner: IBackgroundTaskRunner<'scheduled'>;
  started: Array<{ taskId: string; emit?: IBackgroundTaskStart['emit'] }>;
}

function createFakeScheduledRunner(): IFakeScheduled {
  const started: IFakeScheduled['started'] = [];
  const runner: IBackgroundTaskRunner<'scheduled'> = {
    kind: 'scheduled',
    start(task: IBackgroundTaskStart<'scheduled'>): IBackgroundTaskHandle<'scheduled'> {
      started.push({ taskId: task.taskId, emit: task.emit });
      return {
        taskId: task.taskId,
        result: new Promise<never>(() => {}),
        cancel: () => Promise.resolve(),
      };
    },
  };
  return { runner, started };
}

function scheduledWakeRequest(agentInstruction: string): IScheduledBackgroundTaskRequest {
  return {
    kind: 'scheduled',
    cronExpression: '0 0 * * *',
    agentInstruction,
    label: 'wake',
    mode: 'background',
    parentSessionId: 'session_parent',
    depth: 1,
    cwd: '/workspace',
  };
}

function fire(
  emit: IBackgroundTaskStart['emit'],
  event: Parameters<NonNullable<IBackgroundTaskStart['emit']>>[0],
): void {
  emit?.({ type: 'background_task_sleeping', nextFireAt: '2030-01-01T00:00:00.000Z' });
  emit?.(event);
}

function getExecCtrl(session: InteractiveSession): SessionExecutionController {
  return (session as unknown as { execCtrl: SessionExecutionController }).execCtrl;
}

/** Holds the session as a running command does; the returned function ends it. */
function holdExecution(execCtrl: SessionExecutionController): () => Promise<void> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const command = execCtrl.executeForegroundCommand(
    async () => {
      await held;
      return { success: true, message: 'released' };
    },
    () => Promise.resolve(),
  );
  return async () => {
    release();
    await command;
  };
}

/** Every wake fired so far has been queued or refused. */
const wakesAnswered = (execCtrl: SessionExecutionController): Promise<void> =>
  execCtrl.executionClaim.submissionsSettled;

async function setupSession(): Promise<{
  session: InteractiveSession;
  manager: BackgroundTaskManager;
  started: IFakeScheduled['started'];
}> {
  const { runner, started } = createFakeScheduledRunner();
  const manager = new BackgroundTaskManager({ runners: [runner] });
  const sessionStub = createSessionStub();
  storeAgentToolDeps(sessionStub, { backgroundTaskManager: manager } as unknown as IAgentToolDeps);
  const session = new InteractiveSession({
    host: testHost,
    cwd: process.cwd(),
    session: sessionStub,
  });
  // Touch a background API so the tracker subscribes to the manager.
  session.listBackgroundTasks();
  return { session, manager, started };
}

describe('session wake injection', () => {
  it('a wake injects one agent-wakeup turn carrying the instruction', async () => {
    const { session, manager, started } = await setupSession();
    const execCtrl = getExecCtrl(session);
    holdExecution(execCtrl);

    const created = await manager.spawn(scheduledWakeRequest('check the build'));
    fire(started[0]?.emit, { type: 'background_task_waking', instruction: 'check the build' });
    await wakesAnswered(execCtrl);

    expect(execCtrl.pending.contents).toHaveLength(1);
    expect(execCtrl.pending.contents[0]).toMatchObject({
      input: 'check the build',
      turnId: expect.any(String),
      options: {
        turnSource: 'agent-wakeup',
        wakeTaskId: created.id,
      },
    });
  });

  it('duplicate wakes for the same task id coalesce to a single turn', async () => {
    const { session, manager, started } = await setupSession();
    const execCtrl = getExecCtrl(session);
    holdExecution(execCtrl);

    await manager.spawn(scheduledWakeRequest('do X'));
    // Two real fire cycles (sleeping → waking) for the same task while the first wake is
    // still in flight (the first wake is queued, so its task id remains claimed).
    fire(started[0]?.emit, { type: 'background_task_waking', instruction: 'do X' });
    await wakesAnswered(execCtrl);
    fire(started[0]?.emit, { type: 'background_task_waking', instruction: 'do X' });
    await wakesAnswered(execCtrl);

    expect(execCtrl.pending.contents).toHaveLength(1);
    expect(execCtrl.pendingPrompt).toBe('do X');
  });

  it('while a turn is executing, the wake queues (not interleaved)', async () => {
    const { session, manager, started } = await setupSession();
    const execCtrl = getExecCtrl(session);
    holdExecution(execCtrl); // simulate an in-flight turn

    await manager.spawn(scheduledWakeRequest('queued instruction'));
    fire(started[0]?.emit, { type: 'background_task_waking', instruction: 'queued instruction' });
    await wakesAnswered(execCtrl);

    expect(execCtrl.pendingPrompt).toBe('queued instruction');
    // The queue entry preserves the wake's turn options (agent-wakeup source).
    expect(execCtrl.pending.contents[0]?.options.turnSource).toBe('agent-wakeup');
  });

  it('aborting a queued wake evicts its id so a future wake is not locked out', async () => {
    const { session, manager, started } = await setupSession();
    const execCtrl = getExecCtrl(session);
    const releaseExecution = holdExecution(execCtrl); // a turn is in flight, so the wake queues instead of running

    const created = await manager.spawn(scheduledWakeRequest('follow up'));
    fire(started[0]?.emit, { type: 'background_task_waking', instruction: 'follow up' });
    await wakesAnswered(execCtrl);

    // The wake is queued and its id tracked.
    expect(execCtrl.pendingPrompt).toBe('follow up');
    expect(execCtrl.wakeTaskIds.has(created.id)).toBe(true);

    // Abort drops the queued wake — its id MUST be evicted, or every future wake for this task
    // is silently rejected forever.
    session.abort();
    expect(execCtrl.wakeTaskIds.has(created.id)).toBe(false);

    // A brand-new wake for the same task id is now accepted (not locked out).
    await releaseExecution();
    expect(session.requestWakeup('later', created.id)).toBe(true);
  });

  it('cancelling a scheduled task removes only its pending wake', async () => {
    const { session, manager, started } = await setupSession();
    const execCtrl = getExecCtrl(session);
    holdExecution(execCtrl);

    const first = await manager.spawn(scheduledWakeRequest('first'));
    const second = await manager.spawn(scheduledWakeRequest('second'));
    fire(started[0]?.emit, { type: 'background_task_waking', instruction: 'first' });
    fire(started[1]?.emit, { type: 'background_task_waking', instruction: 'second' });
    await wakesAnswered(execCtrl);
    expect(execCtrl.pending.contents.map((queued) => queued.input)).toEqual(['first', 'second']);

    await session.cancelBackgroundTask(first.id);
    expect(execCtrl.pending.contents.map((queued) => queued.input)).toEqual(['second']);
    expect(execCtrl.wakeTaskIds.has(first.id)).toBe(false);
    expect(execCtrl.wakeTaskIds.has(second.id)).toBe(true);
  });

  it('rejects a wake emitted in the same tick as cancellation before it can queue', async () => {
    const { session, manager, started } = await setupSession();
    const execCtrl = getExecCtrl(session);
    holdExecution(execCtrl);
    const created = await manager.spawn(scheduledWakeRequest('too late'));

    fire(started[0]?.emit, { type: 'background_task_waking', instruction: 'too late' });
    const cancellation = session.cancelBackgroundTask(created.id);
    fire(started[0]?.emit, { type: 'background_task_waking', instruction: 'too late again' });
    await cancellation;
    await wakesAnswered(execCtrl);

    expect(execCtrl.pending.contents).toHaveLength(0);
    expect(execCtrl.wakeTaskIds.has(created.id)).toBe(false);
  });
});
