/**
 * The goals being worked on right now in this process, and the way to ask for the due ones to be
 * started. The goal book is the record; this is what is in progress, from the claim before a run is
 * written until its session has shut down. Whatever has to know, wait for, stop or start a run does it
 * here, so nothing needs the runner to exist before it does.
 */
import type { TPersonalSession } from '../base/sessions/agent.js';
import type { IGoalRun } from './types.js';

export type TRunSession = Pick<
  TPersonalSession,
  'on' | 'off' | 'submit' | 'resolvePermission' | 'shutdown' | 'abort'
>;

/** A goal being claimed: owned from before its persisted claim until its session is registered. */
export interface IRunClaim {
  readonly started: Promise<IGoalRun>;
  readonly completed: Promise<void>;
  readonly finish: () => void;
  cancelled: boolean;
}

/** One look for due goals in progress, which a stop may call off for all goals or for some. */
export interface ITickActivity {
  cancelledAll: boolean;
  readonly cancelled: Set<string>;
  done: Promise<number>;
}

export function createRunList() {
  const running = new Map<string, Promise<void>>();
  const controls = new Map<string, { cancelled: boolean }>();
  const scheduling = new Set<ITickActivity>();
  const recovering = new Map<string, Set<Promise<unknown>>>();
  const claiming = new Map<string, IRunClaim>();
  const kept = new Set<Promise<unknown>>();
  /** The runs' sessions, with the goal each belongs to. */
  const sessions = new Map<TRunSession, string>();
  let start: (() => Promise<number>) | undefined;
  return {
    running,
    controls,
    scheduling,
    recovering,
    claiming,
    sessions,
    /** The runner says how due goals are started. */
    listen(run: () => Promise<number>): void {
      start = run;
    },
    /** Whether a goal is claimed or running. */
    owns: (goalId: string): boolean => running.has(goalId) || claiming.has(goalId),
    /**
     * Start every due goal not already running; returns how many started. With no runner yet none
     * starts, and what is due stays due.
     */
    wake: (): Promise<number> => start?.() ?? Promise.resolve(0),
    /**
     * What goes on once a run has ended: its report on the way to the person, or what its kind does
     * next, which may start another run. Nothing here waits for it but `settled()` without a goal.
     */
    keep(work: Promise<unknown>): void {
      kept.add(work);
      const done = (): boolean => kept.delete(work);
      void work.then(done, done);
    },
    /**
     * Resolves when nothing is left: no look for due goals, no run and no work kept after one. With a
     * goal it resolves when that goal's run has ended, whatever is kept after it, because kept work
     * itself waits for that before it looks for due goals again.
     */
    async settled(goalId?: string): Promise<void> {
      if (goalId !== undefined) {
        while (recovering.has(goalId))
          await Promise.allSettled([...(recovering.get(goalId) ?? [])]);
        while (claiming.has(goalId)) await claiming.get(goalId)!.completed;
        await running.get(goalId);
        return;
      }
      while (scheduling.size > 0 || claiming.size > 0 || running.size > 0 || kept.size > 0)
        await Promise.allSettled([
          ...[...scheduling].map((activity) => activity.done),
          ...[...claiming.values()].map((claim) => claim.completed),
          ...running.values(),
          ...kept,
        ]);
    },
    /** End the turns of the runs in progress (of one goal when given), as a person's Stop does; later runs still start. */
    interrupt(goalId?: string): void {
      for (const activity of scheduling) {
        if (goalId === undefined) activity.cancelledAll = true;
        else activity.cancelled.add(goalId);
      }
      for (const [id, claim] of claiming) {
        if (goalId === undefined || id === goalId) claim.cancelled = true;
      }
      for (const [id, control] of controls) {
        if (goalId === undefined || id === goalId) control.cancelled = true;
      }
      for (const [session, owner] of sessions) {
        if (goalId === undefined || owner === goalId) session.abort();
      }
    },
  };
}

export type TRunList = ReturnType<typeof createRunList>;

/** What the rest of the agent needs of the runs: to ask, wait, stop and start. */
export type TRuns = Pick<TRunList, 'owns' | 'settled' | 'interrupt' | 'wake'>;
