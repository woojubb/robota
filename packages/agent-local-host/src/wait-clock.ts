/** What a wait that looks at a state, pauses and looks again takes its time from. */
export interface IWaitClock {
  now(): number;
  /**
   * Called only when the state was looked at and the wait goes on, so whoever supplies the clock
   * acts between two looks instead of guessing how long they take.
   */
  pause(ms: number): Promise<void>;
}

export const NODE_WAIT_CLOCK: IWaitClock = {
  now: () => Date.now(),
  pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
