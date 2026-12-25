import { onTestFinished } from 'vitest';

/** Whatever tells its listeners about every change: a conversation, or a double that is called. */
export interface IAnnounces {
  subscribe(listener: () => void): () => void;
}

/**
 * Tries the expectation at once and again after every change, and resolves with the first that holds.
 * Should the test end before that, its report says what was still missing.
 */
export function until(source: IAnnounces, expectation: () => void): Promise<void> {
  return new Promise((resolve) => {
    let missing: { error: unknown } | undefined;
    const look = () => {
      try {
        expectation();
        missing = undefined;
      } catch (error) {
        missing = { error };
        return;
      }
      stop();
      resolve();
    };
    const stop = source.subscribe(look);
    onTestFinished(() => {
      stop();
      if (missing) throw missing.error;
    });
    look();
  });
}
