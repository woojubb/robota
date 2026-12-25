/**
 * The waits for the state locks, decided by a test. A lock tells nobody that somebody waits for it, but
 * whoever finds it held asks for time to pass before the next try: the first time asked for says so.
 */
import { sleepInRealTime } from '../base/host/node/shared-lock.js';

import type { TSleep } from '../base/host/host.js';

export interface ILockWaits {
  /** Hand this to whoever may wait; until a test holds the waits, they pass in real time. */
  readonly sleep: TSleep;
  /** From now on, no wait ends before `release`. */
  hold(): void;
  /** Resolves once the operation waits for a lock, and fails when it ends without having waited. */
  askedBy(operation: Promise<unknown>): Promise<void>;
  /** Ends the waits: let go of the lock first, since each is followed by another try. */
  release(): void;
  /** From now on, a wait ends at once. Returns the times asked for, which grow as they are. */
  skip(): readonly number[];
}

export function createLockWaits(): ILockWaits {
  let pass: TSleep = sleepInRealTime;
  let ask = (): void => undefined;
  let end = (): void => undefined;
  let asked = Promise.resolve();
  return {
    sleep: (ms) => pass(ms),
    hold() {
      asked = new Promise<void>((resolve) => {
        ask = resolve;
      });
      const ended = new Promise<void>((resolve) => {
        end = resolve;
      });
      pass = () => {
        ask();
        return ended;
      };
    },
    askedBy: (operation) =>
      Promise.race([
        asked,
        operation.then((): never => {
          throw new Error('It ended without waiting for a lock');
        }),
      ]),
    release() {
      pass = sleepInRealTime;
      end();
    },
    skip() {
      const times: number[] = [];
      pass = async (ms) => {
        times.push(ms);
      };
      return times;
    },
  };
}
