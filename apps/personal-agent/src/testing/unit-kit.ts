/**
 * A unit gate for tests: its lease timers run on a clock the test advances and its quiet interval
 * passes without waiting, so nothing here ever sleeps.
 */
import { createUnitActivity } from '../base/unit/activity.js';

import type { IUnitActivity, IUnitTimers } from '../base/unit/activity.js';

export interface IManualTimers extends IUnitTimers {
  advance(ms: number): void;
  /** Timers set and neither fired nor cleared. */
  readonly scheduled: number;
}

export function manualTimers(): IManualTimers {
  let now = 0;
  let next = 0;
  const entries = new Map<number, { at: number; run: () => void }>();
  return {
    set(run, ms) {
      next += 1;
      entries.set(next, { at: now + ms, run });
      return next;
    },
    clear(handle) {
      entries.delete(handle as number);
    },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...entries]
          .filter(([, entry]) => entry.at <= until)
          .sort(([, a], [, b]) => a.at - b.at);
        const first = due[0];
        if (first === undefined) break;
        entries.delete(first[0]);
        now = first[1].at;
        first[1].run();
      }
      now = until;
    },
    get scheduled() {
      return entries.size;
    },
  };
}

export interface ITestUnit {
  readonly activity: IUnitActivity;
  readonly timers: IManualTimers;
  /** Runs once, inside the next quiet interval, between the two looks of an idle decision. */
  duringQuiet(action: () => void): void;
  /** Resolves when no permit is held: at once, or when the last one is released. */
  settled(): Promise<void>;
}

export function testUnit(): ITestUnit {
  const timers = manualTimers();
  const hooks: (() => void)[] = [];
  const activity = createUnitActivity({
    timers,
    pause: async () => {
      hooks.splice(0).forEach((hook) => hook());
    },
  });
  let onRelease: (() => void)[] = [];
  const released = (): void => {
    const told = onRelease;
    onRelease = [];
    told.forEach((tell) => tell());
  };
  const announced = (release: () => void) => (): void => {
    release();
    released();
  };
  const { enter, admit, track } = activity;
  Object.assign(activity, {
    enter: () => {
      const release = enter();
      return release === undefined ? undefined : announced(release);
    },
    admit: () => {
      const permit = admit();
      return permit === undefined ? undefined : { ...permit, release: announced(permit.release) };
    },
    track: (task) => {
      void track(task).then(released, released);
      return task;
    },
  } satisfies Pick<IUnitActivity, 'enter' | 'admit' | 'track'>);
  return {
    activity,
    timers,
    duringQuiet: (action) => void hooks.push(action),
    settled: async () => {
      while (activity.stats().permits > 0)
        await new Promise<void>((resolve) => onRelease.push(resolve));
    },
  };
}
