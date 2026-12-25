/**
 * Following a run that a test holds on purpose. `settled()` cannot say that such a run has got as far as
 * the test needs, because it is still going: the test holds the model's reply, or a call of a book, and
 * follows the event that says the run has reached it.
 */
import type { IGoalRunner } from '../goals/runner.js';
import type { TModelReply } from './scripted-model.js';

/** A reply the scripted model gives only once `release` is called; `asked` resolves when it is asked for. */
export function heldReply(reply: TModelReply) {
  let ask!: () => void;
  let release!: () => void;
  const asked = new Promise<void>((resolve) => {
    ask = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    asked,
    release,
    reply: async (): Promise<TModelReply> => {
      ask();
      await released;
      return reply;
    },
  };
}

/**
 * Waits for what a held run must reach. Runs that all end without reaching it fail the test at once, so
 * the run must have been asked for already: by `runDue()`, or by a request that has been answered. A look
 * for due goals counts from the moment it is asked for, before it has claimed any.
 */
export function reachedBy<T>(runner: Pick<IGoalRunner, 'settled'>, event: Promise<T>): Promise<T> {
  return Promise.race([
    event,
    runner.settled().then((): never => {
      throw new Error('Every run ended before it reached what the test waits for');
    }),
  ]);
}
