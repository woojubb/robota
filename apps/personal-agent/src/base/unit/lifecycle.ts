/**
 * The start and the stop of a unit, and what the start started: one owner for the three, so whatever
 * asks whether the unit runs (a request, the stop) asks it here, and what was started is a value of the
 * started state instead of a variable that the start fills in later.
 *
 * A unit starts once. While it starts, what it is starting is nobody else's yet; a start that fails
 * leaves the unit not started. A stop is let in at any time and runs each time it is asked: one asked
 * while the start is still running waits for it to settle, so that what the start made is stopped too.
 */

/** Not started; starting; running; and stopping, which the unit stays once a stop was asked for. */
export type TUnitPhase = 'idle' | 'starting' | 'running' | 'stopping';

export interface IUnitLifecycleOptions<TArgs extends readonly unknown[], TStarted> {
  /** Starts what runs only while the unit runs, in its order, and hands it over. */
  readonly start: (...args: TArgs) => Promise<TStarted>;
  /** Stops it, in its order; given what the start handed over, or nothing when no start finished. */
  readonly stop: (started: TStarted | undefined) => Promise<void>;
}

export interface IUnitLifecycle<TArgs extends readonly unknown[], TStarted> {
  readonly phase: TUnitPhase;
  /** What the start handed over, from the moment it finished; kept through the stop. */
  readonly started: TStarted | undefined;
  start(...args: TArgs): Promise<void>;
  stop(): Promise<void>;
}

export function createUnitLifecycle<TArgs extends readonly unknown[], TStarted>(
  options: IUnitLifecycleOptions<TArgs, TStarted>,
): IUnitLifecycle<TArgs, TStarted> {
  let phase: TUnitPhase = 'idle';
  let started: TStarted | undefined;
  /** The start in progress, settled either way, for a stop that comes meanwhile. */
  let starting: Promise<void> = Promise.resolve();
  return {
    get phase() {
      return phase;
    },
    get started() {
      return started;
    },
    start(...args) {
      if (phase !== 'idle') return Promise.reject(new Error('The agent has already been started'));
      phase = 'starting';
      const attempt = options.start(...args).then(
        (made) => {
          started = made;
          if (phase === 'starting') phase = 'running';
        },
        (error: unknown) => {
          if (phase === 'starting') phase = 'idle';
          throw error;
        },
      );
      starting = attempt.catch(() => undefined);
      return attempt;
    },
    async stop() {
      // Only a start still in progress is waited for: otherwise the stop begins in the same turn it is asked.
      const pending = phase === 'starting' ? starting : undefined;
      phase = 'stopping';
      if (pending !== undefined) await pending;
      await options.stop(started);
    },
  };
}
