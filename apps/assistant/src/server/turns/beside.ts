/** Work of one kind that is done by one loop at a time, beside what else goes on. */
import type { ICore } from '../person/core';

export interface IBeside {
  /** Starts the loop unless it is running. Inside a change it starts once that is written. */
  go(): void;
  /** Resolves when it is not running. */
  idle(): Promise<void>;
}

/** `round` does one piece of the work and says whether there is more to do now. */
export function createBeside(
  core: ICore,
  what: string,
  closed: () => boolean,
  round: () => Promise<boolean>,
): IBeside {
  let running: Promise<void> | undefined;

  async function loop(): Promise<void> {
    try {
      while (!closed() && (await round()));
    } finally {
      running = undefined;
    }
  }

  return {
    go() {
      core.beside(what, () => {
        if (running || closed()) return Promise.resolve();
        const work = loop();
        running = work.catch(() => undefined);
        return work;
      });
    },
    idle: () => running ?? Promise.resolve(),
  };
}
