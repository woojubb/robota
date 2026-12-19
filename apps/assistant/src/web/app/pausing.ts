/** Waiting that can be cut short, and how long to wait after a failure. */
const SECOND = 1_000;
const LONGEST_SECONDS = 30;

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}

/** From one second up to thirty, with a random part so that not every page comes back at once. */
export function pauseAfter(failures: number): number {
  const seconds = Math.min(2 ** (failures - 1), LONGEST_SECONDS);
  return Math.max(SECOND, seconds * SECOND * (0.7 + Math.random() * 0.3));
}
