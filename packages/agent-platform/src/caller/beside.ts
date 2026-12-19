/** Work of one kind that is done by one loop at a time, beside what else goes on. */

export interface ICallerGround {
  now(): number;
  change<T>(work: () => T): T;
  beside(what: string, work: () => Promise<void>): void;
  log(event: string, detail: Record<string, unknown>): void;
}

export interface IBeside {
  /** Starts the loop unless it is running. Inside a change it starts once that is written. */
  go(): void;
  /** Resolves when it is not running. */
  idle(): Promise<void>;
}

/** `round` does one piece of the work and says whether there is more to do now. */
export function createBeside(
  ground: ICallerGround,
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
      ground.beside(what, () => {
        if (running || closed()) return Promise.resolve();
        const work = loop();
        running = work.catch(() => undefined);
        return work;
      });
    },
    idle: () => running ?? Promise.resolve(),
  };
}
