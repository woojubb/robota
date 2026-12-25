/**
 * The time a delivery may take, moved by a test. It stands still until the test lets some of it pass, which
 * ends every wait that is no longer than that, as a clock would.
 */
import type { TWait } from '../base/host/host.js';

export interface IDeliveryTime {
  /** Hand this to whoever gives a delivery its time. */
  readonly wait: TWait;
  /** Lets this much time pass for the deliveries under way. */
  pass(ms: number): void;
}

export function createDeliveryTime(): IDeliveryTime {
  let waits: { left: number; readonly end: () => void }[] = [];
  return {
    wait: (ms) => new Promise((resolve) => void waits.push({ left: ms, end: resolve })),
    pass(ms) {
      for (const wait of waits) {
        wait.left -= ms;
        if (wait.left <= 0) wait.end();
      }
      waits = waits.filter((wait) => wait.left > 0);
    },
  };
}
