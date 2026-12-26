import { spawn as spawnMock } from 'node:child_process';
import { once } from 'node:events';

import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { nextScheduledFireOnOrAfter } from '../scheduled-fire-time.js';
import { createScheduledTaskRunner } from '../scheduled-task-runner.js';
import { NODE_BINARY_ENV, nodeCommand } from './node-shell-command.js';
import type {
  IBackgroundTaskHandle,
  IBackgroundTaskStart,
  TBackgroundTaskRunnerEvent,
} from '../../types.js';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

describe('nextScheduledFireOnOrAfter', () => {
  it('selects the first cron slot after a boundary between slots', () => {
    expect(
      nextScheduledFireOnOrAfter('0 */10 * * * *', new Date('2026-09-24T00:16:00.000Z'), {
        timezone: 'UTC',
      })?.toISOString(),
    ).toBe('2026-09-24T00:20:00.000Z');
  });

  it('includes a cron slot exactly at the allowed boundary', () => {
    expect(
      nextScheduledFireOnOrAfter('0 */10 * * * *', new Date('2026-09-24T00:20:00.000Z'), {
        timezone: 'UTC',
      })?.toISOString(),
    ).toBe('2026-09-24T00:20:00.000Z');
  });
});

/** Holds the date and the timers the runner reads; the I/O of a real child goes on. */
function holdClock(): void {
  vi.useFakeTimers({
    now: new Date('2026-01-01T00:00:00.000Z'),
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
}

/** Leaves no child behind, whatever the test did. Ending one takes real timers. */
function endAfterTest(handle: IBackgroundTaskHandle<'scheduled'>): void {
  onTestFinished(async () => {
    vi.useRealTimers();
    await handle.cancel();
  });
}

/** What a runner emitted. A shell fire is over at the `sleeping` its child's end brings. */
function recordEvents() {
  const types: Array<TBackgroundTaskRunnerEvent['type']> = [];
  const waiting: Array<{ count: number; resolve: () => void }> = [];
  const sleepingCount = (): number =>
    types.filter((type) => type === 'background_task_sleeping').length;
  return {
    types,
    emit: (event: TBackgroundTaskRunnerEvent): void => {
      types.push(event.type);
      for (const { count, resolve } of waiting) if (sleepingCount() >= count) resolve();
    },
    /** Resolves once `count` sleeping events have been emitted in all. */
    sleeping: (count: number): Promise<void> =>
      new Promise((resolve) => {
        if (sleepingCount() >= count) resolve();
        else waiting.push({ count, resolve });
      }),
  };
}

async function logLines(handle: IBackgroundTaskHandle<'scheduled'>): Promise<string[]> {
  if (!handle.readLog) throw new Error('readLog should be supported');
  return (await handle.readLog({ offset: 0 })).lines;
}

function makeScheduledTask(
  cronExpression: string,
  command: string,
  emit?: (event: TBackgroundTaskRunnerEvent) => void,
  extra?: { timeoutMs?: number },
): IBackgroundTaskStart<'scheduled'> {
  return {
    taskId: 'sched_1',
    request: {
      kind: 'scheduled',
      cronExpression,
      command,
      label: `scheduled: ${command}`,
      mode: 'background',
      parentSessionId: 'session_1',
      depth: 0,
      cwd: process.cwd(),
      env: { [NODE_BINARY_ENV]: process.execPath },
      ...(extra?.timeoutMs !== undefined ? { timeoutMs: extra.timeoutMs } : {}),
    },
    emit,
  };
}

function restoredWake(events: TBackgroundTaskRunnerEvent[]): IBackgroundTaskStart<'scheduled'> {
  return {
    taskId: 'restore_1',
    request: {
      kind: 'scheduled',
      cronExpression: '* * * * * *',
      agentInstruction: 'wake',
      label: 'wake',
      mode: 'background',
      parentSessionId: 'session_1',
      depth: 0,
      cwd: process.cwd(),
    },
    emit: (event) => events.push(event),
  };
}

describe('createScheduledTaskRunner', () => {
  it('closes the timer and reports claim loss if ownership verification throws', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const events: TBackgroundTaskRunnerEvent[] = [];
      const onClaimLoss = vi.fn();
      const prepared = createScheduledTaskRunner().prepareRestore!(restoredWake(events), {
        paused: false,
        canRun: () => {
          throw new Error('cannot verify');
        },
        onClaimLoss,
      });
      const result = expect(prepared.handle.result).rejects.toThrow(/claim.*lost/i);
      expect(prepared.activate()).toBe('active');
      await vi.advanceTimersByTimeAsync(2000);
      await result;
      expect(events.filter((event) => event.type === 'background_task_waking')).toHaveLength(0);
      expect(onClaimLoss).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rechecks ownership after wake observers and before a shell command starts', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      let owned = true;
      const onClaimLoss = vi.fn();
      const events: TBackgroundTaskRunnerEvent[] = [];
      const wake = restoredWake(events);
      wake.request.command = nodeCommand('process.exit(42)');
      wake.request.env = { [NODE_BINARY_ENV]: process.execPath };
      wake.emit = (event) => {
        events.push(event);
        if (event.type === 'background_task_waking') owned = false;
      };
      const prepared = createScheduledTaskRunner().prepareRestore!(wake, {
        paused: false,
        canRun: () => owned,
        onClaimLoss,
      });
      const result = expect(prepared.handle.result).rejects.toThrow(/claim.*lost/i);
      expect(prepared.activate()).toBe('active');
      await vi.advanceTimersByTimeAsync(1000);
      await result;
      expect(onClaimLoss).toHaveBeenCalledTimes(1);
      expect(events.filter((event) => event.type === 'background_task_waking')).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it('refuses activation when the prepared handle was cancelled', async () => {
    const prepared = createScheduledTaskRunner().prepareRestore!(restoredWake([]), {
      paused: false,
    });
    await prepared.handle.cancel();
    expect(prepared.activate()).toBe('aborted');
  });
  it('continues firing after a restored paused schedule is resumed and edited', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const events: TBackgroundTaskRunnerEvent[] = [];
      const prepared = createScheduledTaskRunner().prepareRestore!(restoredWake(events), {
        paused: true,
      });
      expect(prepared.activate()).toBe('active');
      await prepared.handle.resume!();
      await prepared.handle.editSchedule!({ cronExpression: '* * * * * *' });
      await vi.advanceTimersByTimeAsync(2100);
      expect(
        events.filter((event) => event.type === 'background_task_waking').length,
      ).toBeGreaterThan(0);
      await prepared.handle.cancel();
    } finally {
      vi.useRealTimers();
    }
  });
  it('refuses lifecycle changes until a prepared schedule is activated', async () => {
    const events: TBackgroundTaskRunnerEvent[] = [];
    const prepared = createScheduledTaskRunner().prepareRestore!(restoredWake(events), {
      paused: true,
    });
    try {
      await expect(prepared.handle.pause?.()).rejects.toThrow(/not active/i);
      await expect(prepared.handle.resume?.()).rejects.toThrow(/not active/i);
      await expect(prepared.handle.editSchedule?.({ cronExpression: '0 0 * * *' })).rejects.toThrow(
        /not active/i,
      );
      expect(events).toEqual([]);
    } finally {
      prepared.abort();
    }
  });

  it('runs held shell wakes without overlapping or losing a child process', async () => {
    holdClock();
    const { types, emit, sleeping } = recordEvents();
    const command = nodeCommand("process.stdout.write('ran\\n');");
    const prepared = createScheduledTaskRunner().prepareRestore!(
      makeScheduledTask('* * * * * *', command, emit),
      { paused: false },
    );
    endAfterTest(prepared.handle);
    await vi.advanceTimersByTimeAsync(3000);
    expect(types).toEqual([]);

    prepared.activate();
    // The activation announces itself, then each of the three children its end.
    await sleeping(4);

    expect(types).toEqual([
      'background_task_sleeping',
      'background_task_waking',
      'background_task_sleeping',
      'background_task_waking',
      'background_task_sleeping',
      'background_task_waking',
      'background_task_sleeping',
    ]);
    const lines = await logLines(prepared.handle);
    expect(lines.filter((line) => line === '[stdout] ran')).toHaveLength(3);
  });

  it('holds every wake until a prepared restore is activated, then delivers it asynchronously', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const events: TBackgroundTaskRunnerEvent[] = [];
      const runner = createScheduledTaskRunner();
      const prepared = runner.prepareRestore!(restoredWake(events), { paused: false });
      await vi.advanceTimersByTimeAsync(3000);
      expect(events).toEqual([]);
      prepared.activate();
      expect(events).toEqual([]);
      for (let index = 0; index < 3; index += 1) await Promise.resolve();
      expect(events.filter((event) => event.type === 'background_task_waking')).toHaveLength(3);
      await prepared.handle.cancel();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retains held wakes while paused and delivers them after resume', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const events: TBackgroundTaskRunnerEvent[] = [];
      const task = restoredWake(events);
      let handle: IBackgroundTaskHandle<'scheduled'> | undefined;
      task.emit = (event) => {
        events.push(event);
        if (
          event.type === 'background_task_waking' &&
          events.filter((item) => item.type === 'background_task_waking').length === 1
        ) {
          void handle?.pause?.();
        }
      };
      const prepared = createScheduledTaskRunner().prepareRestore!(task, { paused: false });
      handle = prepared.handle;
      await vi.advanceTimersByTimeAsync(3000);
      prepared.activate();
      for (let index = 0; index < 4; index += 1) await Promise.resolve();
      expect(events.filter((event) => event.type === 'background_task_waking')).toHaveLength(1);
      await handle.resume?.();
      for (let index = 0; index < 4; index += 1) await Promise.resolve();
      expect(events.filter((event) => event.type === 'background_task_waking')).toHaveLength(3);
      await handle.cancel();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a restored paused schedule paused before and after activation', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const events: TBackgroundTaskRunnerEvent[] = [];
      const prepared = createScheduledTaskRunner().prepareRestore!(restoredWake(events), {
        paused: true,
      });
      await vi.advanceTimersByTimeAsync(3000);
      prepared.activate();
      await vi.advanceTimersByTimeAsync(3000);
      expect(events).toEqual([]);
      await prepared.handle.cancel();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not deliver held or later wakes after an aborted restore', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const events: TBackgroundTaskRunnerEvent[] = [];
      const prepared = createScheduledTaskRunner().prepareRestore!(restoredWake(events), {
        paused: false,
      });
      await vi.advanceTimersByTimeAsync(3000);
      prepared.abort();
      prepared.activate();
      await vi.advanceTimersByTimeAsync(3000);
      expect(events).toEqual([]);
      await expect(prepared.handle.result).resolves.toMatchObject({ taskId: 'restore_1' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('has kind "scheduled"', () => {
    const runner = createScheduledTaskRunner();
    expect(runner.kind).toBe('scheduled');
  });

  it('throws when started with wrong task kind', () => {
    const runner = createScheduledTaskRunner();
    const task: IBackgroundTaskStart = {
      taskId: 'bad_1',
      request: {
        kind: 'process',
        command: 'echo hello',
        label: 'process',
        mode: 'background',
        parentSessionId: 'session_1',
        depth: 0,
        cwd: process.cwd(),
      },
    };
    // The compile-time contract rejects this call; keep a runtime guard for untyped JS callers.
    // @ts-expect-error Deliberately pass a process request through the JS boundary.
    expect(() => runner.start(task)).toThrow('Invalid scheduled task kind');
  });

  it('emits background_task_sleeping synchronously on start with a strictly-future nextFireAt', async () => {
    // The initial sleeping event is emitted synchronously inside start(),
    // so the previous "wait 200ms then compare to Date.now()" was a flake — if start ran just
    // before a cron boundary, the 200ms wait crossed it and the (correct-at-emit) nextFireAt
    // fell behind the moved wall clock. Pin the clock so nextFireAt is computed against a known
    // instant and the next-minute invariant is deterministic.
    vi.useFakeTimers();
    try {
      const fixedNow = new Date('2026-01-01T00:00:30.000Z');
      vi.setSystemTime(fixedNow);

      const runner = createScheduledTaskRunner({ timezone: 'UTC' });
      const emittedEvents: TBackgroundTaskRunnerEvent[] = [];
      const task = makeScheduledTask('* * * * *', 'echo hello', (e) => emittedEvents.push(e));
      const handle = runner.start(task);

      // No wait: emitSleeping() runs synchronously during start().
      const sleepingEvent = emittedEvents.find((e) => e.type === 'background_task_sleeping');
      expect(sleepingEvent).toBeDefined();
      if (sleepingEvent?.type === 'background_task_sleeping') {
        // From 00:00:30, the next `* * * * *` fire is the next minute boundary 00:01:00 —
        // deterministic and strictly after the pinned instant.
        expect(sleepingEvent.nextFireAt).toBe('2026-01-01T00:01:00.000Z');
        expect(new Date(sleepingEvent.nextFireAt).getTime()).toBeGreaterThan(fixedNow.getTime());
      }

      await handle.cancel();
    } finally {
      vi.useRealTimers();
    }
  });

  it('executes two commands, retains both outputs in readLog, and emits waking → sleeping cycles', async () => {
    holdClock();
    const { types, emit, sleeping } = recordEvents();
    const command = nodeCommand("process.stdout.write('ran\\n');");
    const handle = createScheduledTaskRunner().start(
      makeScheduledTask('* * * * * *', command, emit),
    );
    endAfterTest(handle);

    vi.advanceTimersByTime(1000);
    await sleeping(2);
    vi.advanceTimersByTime(1000);
    await sleeping(3);

    expect(types).toEqual([
      'background_task_sleeping',
      'background_task_waking',
      'background_task_sleeping',
      'background_task_waking',
      'background_task_sleeping',
    ]);
    const lines = await logLines(handle);
    expect(lines.filter((line) => line === '[stdout] ran')).toHaveLength(2);
  });

  it('kills a hung fire after timeoutMs so subsequent fires still run', async () => {
    holdClock();
    vi.mocked(spawnMock).mockClear();
    const { types, emit, sleeping } = recordEvents();
    const command = nodeCommand("process.stdout.write('hung\\n'); setInterval(() => {}, 1000);");
    const handle = createScheduledTaskRunner().start(
      makeScheduledTask('*/4 * * * * *', command, emit, { timeoutMs: 2_500 }),
    );
    endAfterTest(handle);

    vi.advanceTimersByTime(4000);
    const child = vi.mocked(spawnMock).mock.results[0]?.value as ReturnType<typeof spawnMock>;
    // The command itself runs now, so what the timeout ends is the shell and what it started.
    await once(child.stdout!, 'data');
    vi.advanceTimersByTime(2499);
    expect((await logLines(handle)).join('\n')).not.toContain('timed out');
    vi.advanceTimersByTime(1);
    expect((await logLines(handle)).join('\n')).toContain('fire timed out after 2500ms');

    // It sleeps again at the child's `close`: everything that held its output has ended.
    await sleeping(2);
    expect(child.exitCode ?? child.signalCode).not.toBeNull();
    vi.advanceTimersByTime(1500);

    expect(spawnMock).toHaveBeenCalledTimes(2);
    expect(types).toEqual([
      'background_task_sleeping',
      'background_task_waking',
      'background_task_sleeping',
      'background_task_waking',
    ]);
  });

  it('sets a fire no limit when timeoutMs is zero, as for a process task', async () => {
    holdClock();
    vi.mocked(spawnMock).mockClear();
    const { emit } = recordEvents();
    const command = nodeCommand("process.stdout.write('at work\\n'); setInterval(() => {}, 1000);");
    const handle = createScheduledTaskRunner().start(
      makeScheduledTask('0 0 * * * *', command, emit, { timeoutMs: 0 }),
    );
    endAfterTest(handle);

    vi.advanceTimersByTime(3_600_000);
    const child = vi.mocked(spawnMock).mock.results[0]?.value as ReturnType<typeof spawnMock>;
    await once(child.stdout!, 'data');
    vi.advanceTimersByTime(3_599_999);

    expect((await logLines(handle)).join('\n')).not.toContain('timed out');
  });

  // A paused schedule does not fire, and resumes correctly with the same task id.
  it('does not fire while paused (croner .pause(), not .stop()) and fires again after resume', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    let handle: IBackgroundTaskHandle<'scheduled'> | undefined;
    try {
      const runner = createScheduledTaskRunner();
      const emitted: TBackgroundTaskRunnerEvent[] = [];
      // Agent-wake-only every-second schedule: each fire emits a `waking` event (no child process).
      const task: IBackgroundTaskStart<'scheduled'> = {
        taskId: 'sched_pause_1',
        request: {
          kind: 'scheduled',
          cronExpression: '* * * * * *',
          agentInstruction: 'wake',
          label: 'paused-schedule',
          mode: 'background',
          parentSessionId: 'session_1',
          depth: 0,
          cwd: process.cwd(),
        },
        emit: (e) => emitted.push(e),
      };
      handle = runner.start(task);
      if (!handle.pause || !handle.resume) throw new Error('pause/resume should be supported');

      // Pause immediately, before any tick, then let 2+ scheduled ticks pass.
      await handle.pause();
      await vi.advanceTimersByTimeAsync(2200);
      const wakesWhilePaused = emitted.filter((e) => e.type === 'background_task_waking').length;
      expect(wakesWhilePaused).toBe(0); // zero fires while paused — asserted by absence of wakes, not a flag

      // Resume and observe it fire again — same task identity.
      await handle.resume();
      await vi.advanceTimersByTimeAsync(2200);
      const wakesAfterResume = emitted.filter((e) => e.type === 'background_task_waking').length;
      expect(wakesAfterResume).toBeGreaterThanOrEqual(1);
      expect(handle.taskId).toBe('sched_pause_1');
    } finally {
      try {
        await handle?.cancel();
      } finally {
        vi.useRealTimers();
      }
    }
  });

  // Edit re-arms the schedule in place (same task id) with the new cadence.
  it('edits a schedule in place — new cadence applies, same task id', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:30.000Z'));
      const runner = createScheduledTaskRunner({ timezone: 'UTC' });
      const emitted: TBackgroundTaskRunnerEvent[] = [];
      const task = makeScheduledTask('0 * * * *', 'echo hi', (e) => emitted.push(e)); // hourly
      const handle = runner.start(task);
      if (!handle.editSchedule) throw new Error('editSchedule should be supported');

      // Initial hourly cadence → next fire at the top of the next hour.
      const firstSleeping = emitted.find((e) => e.type === 'background_task_sleeping');
      expect(firstSleeping?.type === 'background_task_sleeping' && firstSleeping.nextFireAt).toBe(
        '2026-01-01T01:00:00.000Z',
      );

      // Re-arm to every-minute: the new cadence takes effect and the task id is unchanged.
      await handle.editSchedule({ cronExpression: '* * * * *' });
      const lastSleeping = [...emitted]
        .reverse()
        .find((e) => e.type === 'background_task_sleeping');
      expect(lastSleeping?.type === 'background_task_sleeping' && lastSleeping.nextFireAt).toBe(
        '2026-01-01T00:01:00.000Z',
      );
      expect(handle.taskId).toBe('sched_1');

      await handle.cancel();
    } finally {
      vi.useRealTimers();
    }
  });

  // Editing while paused re-pauses the rebuilt job and emits no sleeping while paused; resuming
  // then announces the NEW cadence. Locks in the `if (state.paused)` re-pause + no-emit guards.
  it('edit while paused stays paused (no sleeping emit) and resumes with the new cadence', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:30.000Z'));
      const runner = createScheduledTaskRunner({ timezone: 'UTC' });
      const emitted: TBackgroundTaskRunnerEvent[] = [];
      const handle = runner.start(
        makeScheduledTask('0 * * * *', 'echo hi', (e) => emitted.push(e)),
      );
      if (!handle.pause || !handle.resume || !handle.editSchedule) {
        throw new Error('lifecycle methods should be supported');
      }

      await handle.pause();
      const beforeEdit = emitted.filter((e) => e.type === 'background_task_sleeping').length;
      await handle.editSchedule({ cronExpression: '* * * * *' }); // every-minute
      const afterEdit = emitted.filter((e) => e.type === 'background_task_sleeping').length;
      expect(afterEdit).toBe(beforeEdit); // no sleeping emitted while paused

      await handle.resume();
      const lastSleeping = [...emitted]
        .reverse()
        .find((e) => e.type === 'background_task_sleeping');
      // resumed → the NEW every-minute cadence's next fire, not the original hourly one
      expect(lastSleeping?.type === 'background_task_sleeping' && lastSleeping.nextFireAt).toBe(
        '2026-01-01T00:01:00.000Z',
      );

      await handle.cancel();
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolves result promise when cancelled', async () => {
    holdClock();
    const handle = createScheduledTaskRunner().start(makeScheduledTask('* * * * *', 'echo hello'));
    endAfterTest(handle);

    await handle.cancel();

    await expect(handle.result).resolves.toMatchObject({
      taskId: 'sched_1',
      kind: 'scheduled',
    });
  });
});
