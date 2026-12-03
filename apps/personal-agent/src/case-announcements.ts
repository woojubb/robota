import type { createUnitActivity } from './unit-activity.js';

/** Track the independent writes caused by an already accepted case question. */
export function createCaseAnnouncements<T>(options: {
  readonly activity?: Pick<ReturnType<typeof createUnitActivity>, 'enter'>;
  readonly react: (event: T) => Promise<void>;
  readonly deliver: (event: T) => Promise<void>;
}) {
  let pending = 0;
  return {
    announce(event: T): Promise<void> {
      pending += 1;
      return new Promise<void>((resolve) => {
        const attempt = (): void => {
          const leave = options.activity?.enter();
          if (options.activity !== undefined && leave === undefined) {
            const timer = setTimeout(attempt, 250);
            timer.unref();
            return;
          }
          // Each side effect is started only after admission, and both are settled before release.
          void Promise.allSettled([
            Promise.resolve().then(() => options.react(event)),
            Promise.resolve().then(() => options.deliver(event)),
          ]).then(() => {
            leave?.();
            pending -= 1;
            resolve();
          });
        };
        attempt();
      });
    },
    assertIdle(): void {
      if (pending !== 0) throw new Error('Case notifications are still pending.');
    },
  };
}
