/**
 * Host-owned admission for the work a session starts.
 *
 * A host that must stop for maintenance has to know when nothing is running and that nothing new
 * will start. Every way a session starts model work holds a permit from before it starts until it
 * has fully settled, including its bookkeeping; a host that refuses a permit has closed the door.
 */

/** Admission shared by the sessions a host runs. Absent, nothing is gated. */
export interface ISessionActivity {
  /**
   * A permit to hold until the work has settled, released by calling it, or `undefined` when the
   * host is closed to new work (the runtime is paused for maintenance). Synchronous.
   */
  enter(): (() => void) | undefined;
}

export const SESSION_PAUSED_MESSAGE =
  'The runtime is paused for maintenance. Try again once it reopens.';

/** A permit that is released once, however many exit paths reach for it. */
export function onceReleased(leave: () => void): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    leave();
  };
}

/** The permit of one accepted turn, from its submission to the end of its execution. */
export interface ITurnPermit {
  /** Execution has taken the permit over: from here only `release` frees it. */
  begin(): void;
  release(): void;
  /** Frees the permit unless execution took it over: the turn settled without ever running. */
  releaseUnlessBegun(): void;
}

export function createTurnPermit(leave: () => void): ITurnPermit {
  const release = onceReleased(leave);
  let begun = false;
  return {
    begin: () => {
      begun = true;
    },
    release,
    releaseUnlessBegun: () => {
      if (!begun) release();
    },
  };
}

/**
 * Re-runs a start the gate refused until it is admitted. Only the start is retried: the intent it
 * stands for was left untouched while it waited, so every retry decides again whether it is still wanted.
 */
export class HeldStarts {
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly retryMs: number) {}

  has(key: string): boolean {
    return this.#timers.has(key);
  }

  /** Holds one retry per key; a start already held for it is the one that stays. */
  hold(key: string, retry: () => void): void {
    if (this.#timers.has(key)) return;
    const timer = setTimeout(() => {
      this.#timers.delete(key);
      retry();
    }, this.retryMs);
    // The retry is housekeeping: it must never be what keeps the process alive.
    if (typeof timer === 'object' && 'unref' in timer) timer.unref();
    this.#timers.set(key, timer);
  }

  drop(key: string): void {
    const timer = this.#timers.get(key);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.#timers.delete(key);
  }

  clear(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }
}
