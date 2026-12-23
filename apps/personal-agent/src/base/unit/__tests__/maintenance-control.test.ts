/**
 * What the host's quiesce, resume and stop do to a unit. The stop's effects are fakes that record the
 * order they run in and can fail at any step; the gate is the real one on a clock the test advances.
 */
import { describe, expect, it, vi } from 'vitest';

import { createMaintenanceController } from '../maintenance-control.js';
import { assertUnsealed } from '../activity.js';
import { testUnit } from '../../../testing/unit-kit.js';

import type { IMaintenanceController, IStopSettle } from '../maintenance-control.js';
import type { TClearOutcome } from '../processes.js';

function setup(
  overrides: {
    closeIngress?: () => Promise<void>;
    closeBrowser?: () => Promise<void>;
    clearProcesses?: () => Promise<TClearOutcome>;
    checkpointSessions?: () => void;
    syncState?: () => Promise<unknown>;
    releaseSessions?: () => void;
  } = {},
  unit = testUnit(),
  settle: IStopSettle = { rounds: 3, waitMs: 10, sleep: async () => undefined },
) {
  const steps: string[] = [];
  const controller: IMaintenanceController = createMaintenanceController({
    activity: unit.activity,
    stateDir: '/unused',
    settle,
    closeIngress:
      overrides.closeIngress ??
      (async () => {
        steps.push('ingress');
      }),
    closeBrowser:
      overrides.closeBrowser ??
      (async () => {
        steps.push('browser');
      }),
    clearProcesses:
      overrides.clearProcesses ??
      (async () => {
        steps.push('processes');
        return { status: 'cleared', killed: 0 };
      }),
    checkpointSessions:
      overrides.checkpointSessions ??
      (() => {
        steps.push('checkpoint');
      }),
    syncState:
      overrides.syncState ??
      (async () => {
        steps.push('state');
      }),
    ...(overrides.releaseSessions !== undefined && { releaseSessions: overrides.releaseSessions }),
  });
  return { ...unit, controller, steps };
}

describe('quiesce', () => {
  it('answers idle when nothing is in flight, and busy while something is, keeping admission closed', async () => {
    const { controller, activity } = setup();
    const leave = activity.enter()!;
    expect(await controller.quiesce('op-1', 5_000)).toBe('busy');
    // Admission stays closed for the lease, so what is in flight can finish.
    expect(activity.enter()).toBeUndefined();
    leave();
    expect(await controller.quiesce('op-1', 5_000)).toBe('idle');
  });

  it('answers conflict to another operation while a lease is active, and renews its own', async () => {
    const { controller, timers, activity } = setup();
    expect(await controller.quiesce('op-1', 1_000)).toBe('idle');
    expect(await controller.quiesce('op-2', 1_000)).toBe('conflict');
    timers.advance(900);
    expect(await controller.quiesce('op-1', 1_000)).toBe('idle');
    timers.advance(900);
    expect(activity.open).toBe(false);
  });

  it('answers busy for a lease that ended while the decision was being made', async () => {
    const { controller, duringQuiet } = setup();
    duringQuiet(() => controller.resume('op-1'));
    expect(await controller.quiesce('op-1', 5_000)).toBe('busy');
  });

  it('reopens by itself when the lease lapses, so an operation that vanished costs only the lease', async () => {
    const { controller, timers, activity } = setup();
    await controller.quiesce('op-1', 1_000);
    timers.advance(1_000);
    expect(activity.enter()).toBeTypeOf('function');
  });
});

describe('resume', () => {
  it('releases the lease and reopens admission, again and for an unknown operation', async () => {
    const { controller, activity } = setup();
    await controller.quiesce('op-1', 5_000);
    expect(controller.resume('op-1')).toBe('released');
    expect(activity.enter()).toBeTypeOf('function');
    expect(controller.resume('op-1')).toBe('released');
    expect(controller.resume('never-seen')).toBe('released');
  });

  it('makes a late quiesce for the ended operation a conflict', async () => {
    const { controller, activity } = setup();
    await controller.quiesce('op-1', 5_000);
    controller.resume('op-1');
    expect(await controller.quiesce('op-1', 5_000)).toBe('conflict');
    expect(activity.open).toBe(true);
  });
});

describe('stop', () => {
  it('is refused outside an active lease of the same operation, and runs nothing', async () => {
    const { controller, steps, timers } = setup();
    const refused = await controller.stop('op-1');
    expect(refused).toMatchObject({ status: 'conflict', failure: { step: 'lease' } });
    // Nothing was closed, so the unit goes on serving as it was.
    expect(refused).not.toHaveProperty('ingressClosed');
    await controller.quiesce('op-1', 1_000);
    expect(await controller.stop('op-2')).toMatchObject({ status: 'conflict' });
    timers.advance(1_000);
    expect(await controller.stop('op-1')).toMatchObject({ status: 'conflict' });
    expect(steps).toEqual([]);
  });

  it('closes the browser, clears the processes, checkpoints the sessions and flushes the state, in that order', async () => {
    const { controller, steps } = setup();
    await controller.quiesce('op-1', 5_000);
    expect(await controller.stop('op-1')).toEqual({ status: 'stopping' });
    expect(steps).toEqual(['ingress', 'browser', 'processes', 'checkpoint', 'state']);
  });

  it('lets the sessions go only once the unit is sealed and has stopped for good', async () => {
    const unit = testUnit();
    const sealedAtRelease: boolean[] = [];
    let flushes = 0;
    const { controller } = setup(
      {
        syncState: async () => {
          if ((flushes += 1) === 1) throw new Error('flush failed');
        },
        releaseSessions: () => sealedAtRelease.push(unit.activity.sealed),
      },
      unit,
    );
    await controller.quiesce('op-1', 5_000);
    expect(await controller.stop('op-1')).toMatchObject({ status: 'conflict' });
    expect(sealedAtRelease).toEqual([]);
    expect(await controller.stop('op-1')).toEqual({ status: 'stopping' });
    expect(sealedAtRelease).toEqual([true]);
  });

  it('closes admission for good, and a repeated stop gets the same answer without running again', async () => {
    const { controller, activity, steps, timers } = setup();
    await controller.quiesce('op-1', 1_000);
    await controller.stop('op-1');
    expect(activity.enter()).toBeUndefined();
    expect(await controller.quiesce('op-1', 1_000)).toBe('conflict');
    expect(await controller.quiesce('op-2', 1_000)).toBe('conflict');
    expect(controller.resume('op-1')).toBe('conflict');
    timers.advance(60_000);
    expect(activity.enter()).toBeUndefined();
    expect(await controller.stop('op-1')).toEqual({ status: 'stopping' });
    expect(steps).toEqual(['ingress', 'browser', 'processes', 'checkpoint', 'state']);
  });

  it('answers busy and touches nothing when work admitted before the lease is still in flight, keeping the lease', async () => {
    const { controller, activity, steps } = setup();
    const inFlight = activity.enter()!;
    expect(await controller.quiesce('op-1', 5_000)).toBe('busy');
    expect(await controller.stop('op-1')).toEqual({ status: 'busy' });
    expect(steps).toEqual([]);
    expect(activity.holds('op-1')).toBe(true);
    expect(activity.enter()).toBeUndefined();
    inFlight();
    expect(await controller.stop('op-1')).toEqual({ status: 'stopping' });
    expect(steps).toEqual(['ingress', 'browser', 'processes', 'checkpoint', 'state']);
  });

  it('looks again for a few rounds when work appears after the steps, and stops once it has ended', async () => {
    const unit = testUnit();
    let pending = 0;
    let flushes = 0;
    let sleeps = 0;
    unit.activity.count('consent flows', () => pending);
    const { controller, activity } = setup(
      {
        syncState: async () => {
          // The last look of the decision sees a sign-in that began while the state was flushed.
          if ((flushes += 1) === 1) unit.duringQuiet(() => (pending = 1));
        },
      },
      unit,
      {
        rounds: 3,
        waitMs: 10,
        sleep: async () => {
          // The sign-in finishes within the wait, as an in-flight read does.
          if ((sleeps += 1) === 2) pending = 0;
        },
      },
    );
    await controller.quiesce('op-1', 5_000);
    expect(await controller.stop('op-1')).toEqual({ status: 'stopping' });
    expect(sleeps).toBe(2);
    expect(activity.sealed).toBe(true);
  });

  it('answers a conflict that says the ingress is closed, with the lease kept, when work outlasts the rounds', async () => {
    const unit = testUnit();
    let pending = 0;
    let flushes = 0;
    const waits: number[] = [];
    unit.activity.count('consent flows', () => pending);
    const { controller, activity } = setup(
      {
        syncState: async () => {
          if ((flushes += 1) === 1) unit.duringQuiet(() => (pending = 1));
        },
      },
      unit,
      { rounds: 3, waitMs: 10, sleep: async (ms) => void waits.push(ms) },
    );
    await controller.quiesce('op-1', 5_000);
    expect(await controller.stop('op-1')).toMatchObject({
      status: 'conflict',
      failure: { step: 'idle' },
      ingressClosed: true,
    });
    // The first look and three more, with the wait between each.
    expect(waits).toEqual([10, 10, 10]);
    expect(activity.holds('op-1')).toBe(true);
    expect(activity.enter()).toBeUndefined();
    pending = 0;
    expect(await controller.stop('op-1')).toEqual({ status: 'stopping' });
  });

  describe.each([
    [
      'ingress',
      { closeIngress: () => Promise.reject(new Error('the listener would not close')) },
      /listener would not close/u,
    ],
    [
      'browser',
      { closeBrowser: () => Promise.reject(new Error('the browser would not close')) },
      /would not close/u,
    ],
    [
      'processes',
      {
        clearProcesses: async (): Promise<TClearOutcome> => ({ status: 'survivors', pids: [7, 9] }),
      },
      /survived: 7, 9/u,
    ],
    [
      'processes',
      { clearProcesses: () => Promise.reject(new Error('could not read the table')) },
      /could not read the table/u,
    ],
    [
      'processes',
      {
        clearProcesses: async (): Promise<TClearOutcome> => ({
          status: 'unsafe',
          reason: 'runs as root',
        }),
      },
      /runs as root/u,
    ],
    [
      'checkpoint',
      {
        checkpointSessions: () => {
          throw new AggregateError([new Error('chat a was not confirmed')], 'A checkpoint failed');
        },
      },
      /chat a was not confirmed/u,
    ],
    [
      'state',
      { syncState: () => Promise.reject(new Error('flush failed at /state/x')) },
      /flush failed at \/state\/x/u,
    ],
  ] as const)('a failing %s step', (step, effect, message) => {
    it('answers conflict, names the step, and leaves the unit quiesced under its lease and not stopped', async () => {
      const { controller, activity, timers } = setup(effect);
      await controller.quiesce('op-1', 1_000);
      const outcome = await controller.stop('op-1');
      // The ingress cannot be reopened, so the outcome says so and the caller ends the unit.
      expect(outcome).toMatchObject({ status: 'conflict', failure: { step }, ingressClosed: true });
      expect(outcome.status === 'conflict' && outcome.failure.message).toMatch(message);
      expect(activity.holds('op-1')).toBe(true);
      expect(activity.enter()).toBeUndefined();
      // Quiesce renews the same lease, so the unit was not stopped.
      expect(await controller.quiesce('op-1', 1_000)).toBe('idle');
      // The lease is the host's to renew or let lapse, as it was.
      timers.advance(1_000);
      expect(activity.enter()).toBeTypeOf('function');
    });
  });

  it('closes the ingress first once the unit is idle, and not at all while it is busy', async () => {
    const { controller, activity, steps } = setup();
    const inFlight = activity.enter()!;
    await controller.quiesce('op-1', 5_000);
    expect(await controller.stop('op-1')).toEqual({ status: 'busy' });
    // A unit that is still busy stays reachable: the person's answer to an approval is how it clears.
    expect(steps).toEqual([]);
    inFlight();
    await controller.stop('op-1');
    expect(steps[0]).toBe('ingress');
  });

  it('runs nothing after a failure to close the ingress, and tries it again on the next stop', async () => {
    const closeIngress = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('still open'))
      .mockResolvedValue(undefined);
    const { controller, steps, activity } = setup({ closeIngress });
    await controller.quiesce('op-1', 5_000);
    expect(await controller.stop('op-1')).toMatchObject({
      status: 'conflict',
      failure: { step: 'ingress' },
      // Closing is not atomic: a listener may be gone, so a failure to close counts as closed.
      ingressClosed: true,
    });
    expect(steps).toEqual([]);
    expect(activity.sealed).toBe(false);
    expect(await controller.stop('op-1')).toEqual({ status: 'stopping' });
    expect(closeIngress).toHaveBeenCalledTimes(2);
  });

  describe('the seal', () => {
    it('begins once the state is flushed: a write before then is allowed, and every one after is refused', async () => {
      const unit = testUnit();
      const during: Record<string, boolean> = {};
      const { controller, activity } = setup(
        {
          checkpointSessions: () => {
            during['checkpoint'] = activity.sealed;
          },
          syncState: async () => {
            during['flush'] = activity.sealed;
            // The last look of the decision happens after the seal.
            unit.duringQuiet(() => {
              during['lastLook'] = activity.sealed;
            });
          },
        },
        unit,
      );
      await controller.quiesce('op-1', 5_000);
      expect(() => assertUnsealed(activity)).not.toThrow();
      expect(await controller.stop('op-1')).toEqual({ status: 'stopping' });
      expect(during).toEqual({ checkpoint: false, flush: false, lastLook: true });
      expect(() => assertUnsealed(activity)).toThrow(/stopping/u);
    });

    it('is lifted when the last look still finds work after its rounds, so the lease is as it was', async () => {
      const unit = testUnit();
      let pending = 0;
      let flushes = 0;
      unit.activity.count('read in flight', () => pending);
      const { controller, activity } = setup(
        {
          syncState: async () => {
            if ((flushes += 1) === 1) unit.duringQuiet(() => (pending = 1));
          },
        },
        unit,
      );
      await controller.quiesce('op-1', 5_000);
      expect(await controller.stop('op-1')).toMatchObject({
        status: 'conflict',
        failure: { step: 'idle' },
      });
      expect(activity.sealed).toBe(false);
      expect(() => assertUnsealed(activity)).not.toThrow();
      pending = 0;
      expect(await controller.stop('op-1')).toEqual({ status: 'stopping' });
      expect(activity.sealed).toBe(true);
    });

    it('is never begun by a stop that failed before the state was flushed', async () => {
      const { controller, activity } = setup({
        syncState: () => Promise.reject(new Error('flush failed')),
      });
      await controller.quiesce('op-1', 5_000);
      await controller.stop('op-1');
      expect(activity.sealed).toBe(false);
    });
  });

  it('can be tried again after a failure and then succeeds', async () => {
    const checkpoint = vi
      .fn<() => void>()
      .mockImplementationOnce(() => {
        throw new Error('flaky');
      })
      .mockImplementation(() => undefined);
    const { controller } = setup({ checkpointSessions: checkpoint });
    await controller.quiesce('op-1', 5_000);
    expect(await controller.stop('op-1')).toMatchObject({ status: 'conflict' });
    expect(await controller.stop('op-1')).toEqual({ status: 'stopping' });
    expect(checkpoint).toHaveBeenCalledTimes(2);
  });

  describe('while it runs', () => {
    it('starts nothing: admission stays closed, a lapsing lease does not reopen it, and no other operation can interrupt', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const seen: unknown[] = [];
      const harness = setup({
        closeBrowser: async () => {
          await gate;
        },
      });
      const { controller, activity, timers } = harness;
      await controller.quiesce('op-1', 1_000);
      const stopping = controller.stop('op-1');
      await Promise.resolve();
      timers.advance(10_000);
      seen.push(activity.enter(), activity.admit());
      seen.push(
        await controller.quiesce('op-2', 1_000),
        await controller.quiesce('op-1', 1_000),
        controller.resume('op-1'),
      );
      expect(seen).toEqual([undefined, undefined, 'conflict', 'conflict', 'conflict']);
      // A second stop for the same operation joins this one; another operation's is refused.
      const joined = controller.stop('op-1');
      expect(await controller.stop('op-2')).toMatchObject({ status: 'conflict' });
      release();
      expect(await stopping).toEqual({ status: 'stopping' });
      expect(await joined).toEqual({ status: 'stopping' });
      expect(harness.steps).toEqual(['ingress', 'processes', 'checkpoint', 'state']);
      expect(activity.enter()).toBeUndefined();
    });
  });
});
