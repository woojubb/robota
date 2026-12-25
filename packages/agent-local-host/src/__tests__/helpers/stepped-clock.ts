import type { IWaitClock } from '../../wait-clock.js';

export interface ISteppedClock extends IWaitClock {
  /** How often the wait looked at the state and went on waiting. */
  readonly pauses: number;
}

/**
 * A clock whose time stands still and whose pauses run `steps`, one each: what happens between two
 * looks of the wait under test. A pause after the last step means that the wait goes on although
 * everything it waits for has happened, and fails it.
 */
export function steppedClock(...steps: ReadonlyArray<() => void | Promise<void>>): ISteppedClock {
  let pauses = 0;
  return {
    get pauses() {
      return pauses;
    },
    now: () => 0,
    pause: async () => {
      const step = steps[pauses];
      pauses += 1;
      if (step === undefined) throw new Error('The wait went on after its last step.');
      await step();
    },
  };
}
