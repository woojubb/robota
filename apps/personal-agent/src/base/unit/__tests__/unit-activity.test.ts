/**
 * The one gate every producer of work goes through: permits, the lease a quiesce takes, and the idle
 * decision. Time is a clock the test advances; nothing sleeps.
 */
import { describe, expect, it } from 'vitest';

import { testUnit } from '../../../testing/unit-kit.js';

describe('permits', () => {
  it('are handed out while admission is open and counted until released', () => {
    const { activity } = testUnit();
    const first = activity.enter();
    const second = activity.admit();
    expect(first).toBeTypeOf('function');
    expect(second).toBeDefined();
    expect(activity.stats().permits).toBe(2);
    first?.();
    second?.release();
    expect(activity.stats()).toMatchObject({ permits: 0, doubleReleases: 0 });
  });

  it('are released once; a second release is counted, never taken for another permit', () => {
    const { activity } = testUnit();
    const leave = activity.enter()!;
    leave();
    leave();
    expect(activity.stats()).toMatchObject({ permits: 0, doubleReleases: 1 });
  });

  it('are refused while a lease is active and handed out again once it ends', () => {
    const { activity } = testUnit();
    expect(activity.quiesce('op-1', 5_000)).toBe('quiesced');
    expect(activity.open).toBe(false);
    expect(activity.enter()).toBeUndefined();
    expect(activity.admit()).toBeUndefined();
    expect(activity.resume('op-1')).toBe('released');
    expect(activity.enter()).toBeTypeOf('function');
  });

  it('admit sessions opened on a permit for as long as it is held, even under a lease', () => {
    const { activity } = testUnit();
    const permit = activity.admit()!;
    activity.quiesce('op-1', 5_000);
    const nested = permit.activity.enter();
    expect(nested).toBeTypeOf('function');
    expect(activity.stats().permits).toBe(1);
    permit.release();
    expect(permit.activity.enter()).toBeUndefined();
  });

  it('count work that is already running, and are never refused', async () => {
    const { activity } = testUnit();
    activity.quiesce('op-1', 5_000);
    let finish!: () => void;
    const running = activity.track(new Promise<void>((resolve) => (finish = resolve)));
    expect(activity.stats().permits).toBe(1);
    finish();
    await running;
    await Promise.resolve();
    expect(activity.stats().permits).toBe(0);
    const failing = activity.track(Promise.reject(new Error('failed')));
    await failing.catch(() => undefined);
    await Promise.resolve();
    expect(activity.stats()).toMatchObject({ permits: 0, doubleReleases: 0 });
  });
});

describe('a lease', () => {
  it('is renewed by the same operation and refused to another while it is active', () => {
    const { activity, timers } = testUnit();
    expect(activity.quiesce('op-1', 1_000)).toBe('quiesced');
    timers.advance(900);
    expect(activity.quiesce('op-1', 1_000)).toBe('quiesced');
    timers.advance(900);
    expect(activity.open).toBe(false);
    expect(activity.quiesce('op-2', 1_000)).toBe('conflict');
    expect(activity.holds('op-1')).toBe(true);
    expect(activity.holds('op-2')).toBe(false);
  });

  it('lapses by itself, reopening admission without a resume', () => {
    const { activity, timers } = testUnit();
    activity.quiesce('op-1', 1_000);
    timers.advance(1_000);
    expect(activity.open).toBe(true);
    expect(activity.enter()).toBeTypeOf('function');
    expect(activity.holds('op-1')).toBe(false);
    // Another operation may now take the lease.
    expect(activity.quiesce('op-2', 1_000)).toBe('quiesced');
  });

  it('is ended by resume, for an operation that never held it as well, and is remembered', () => {
    const { activity } = testUnit();
    activity.quiesce('op-1', 5_000);
    expect(activity.resume('op-2')).toBe('released');
    expect(activity.open).toBe(false);
    expect(activity.resume('op-1')).toBe('released');
    expect(activity.resume('op-1')).toBe('released');
    expect(activity.open).toBe(true);
    // A late request for either ended operation can never take the lease.
    expect(activity.quiesce('op-1', 5_000)).toBe('conflict');
    expect(activity.quiesce('op-2', 5_000)).toBe('conflict');
    expect(activity.open).toBe(true);
  });

  it('must be a positive whole number of milliseconds', () => {
    const { activity } = testUnit();
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      expect(() => activity.quiesce('op-1', bad)).toThrow(RangeError);
    }
  });
});

describe('idle', () => {
  it('is false while a permit is held and true once none is, decided twice', async () => {
    const { activity } = testUnit();
    const leave = activity.enter()!;
    expect(await activity.idle()).toBe(false);
    leave();
    expect(await activity.idle()).toBe(true);
  });

  it('is false while any pending count is above zero, and names it', async () => {
    const { activity } = testUnit();
    let debts = 1;
    activity.count('owed redactions', () => debts);
    expect(await activity.idle()).toBe(false);
    expect(activity.stats().pending).toEqual({ 'owed redactions': 1 });
    debts = 0;
    expect(await activity.idle()).toBe(true);
  });

  it('is false when work appears during the quiet interval', async () => {
    const { activity, duringQuiet } = testUnit();
    let pending = 0;
    activity.count('consent flows', () => pending);
    duringQuiet(() => {
      pending = 1;
    });
    expect(await activity.idle()).toBe(false);
  });
});

describe('a stop', () => {
  it('is only valid inside the active lease of the same operation', () => {
    const { activity, timers } = testUnit();
    expect(activity.beginStop('op-1')).toBeUndefined();
    activity.quiesce('op-1', 1_000);
    expect(activity.beginStop('op-2')).toBeUndefined();
    timers.advance(1_000);
    expect(activity.beginStop('op-1')).toBeUndefined();
  });

  it('pins the lease while it runs, and hands it back as it was when it fails', () => {
    const { activity, timers } = testUnit();
    activity.quiesce('op-1', 1_000);
    const hold = activity.beginStop('op-1')!;
    timers.advance(5_000);
    expect(activity.open).toBe(false);
    expect(activity.enter()).toBeUndefined();
    // Neither a renewal, a resume nor another stop can interrupt it.
    expect(activity.quiesce('op-1', 1_000)).toBe('conflict');
    expect(activity.resume('op-1')).toBe('conflict');
    expect(activity.beginStop('op-1')).toBeUndefined();
    hold.abort();
    expect(activity.holds('op-1')).toBe(true);
    expect(activity.open).toBe(false);
    // The lease runs again from the failure, and lapses on its own.
    timers.advance(1_000);
    expect(activity.open).toBe(true);
  });

  it('seals the unit when told, lifts the seal when it fails and keeps it when it succeeds', () => {
    const { activity } = testUnit();
    expect(activity.sealed).toBe(false);
    activity.quiesce('op-1', 1_000);
    const failing = activity.beginStop('op-1')!;
    failing.seal();
    expect(activity.sealed).toBe(true);
    failing.abort();
    expect(activity.sealed).toBe(false);
    // A hold that has ended seals nothing.
    failing.seal();
    expect(activity.sealed).toBe(false);

    const succeeding = activity.beginStop('op-1')!;
    succeeding.seal();
    succeeding.complete();
    expect(activity.sealed).toBe(true);
    succeeding.abort();
    expect(activity.sealed).toBe(true);
  });

  it('closes admission for good when it succeeds', () => {
    const { activity, timers } = testUnit();
    activity.quiesce('op-1', 1_000);
    activity.beginStop('op-1')!.complete();
    expect(timers.scheduled).toBe(0);
    expect(activity.open).toBe(false);
    expect(activity.enter()).toBeUndefined();
    expect(activity.quiesce('op-1', 1_000)).toBe('conflict');
    expect(activity.quiesce('op-2', 1_000)).toBe('conflict');
    expect(activity.resume('op-1')).toBe('conflict');
    expect(activity.holds('op-1')).toBe(false);
  });
});
