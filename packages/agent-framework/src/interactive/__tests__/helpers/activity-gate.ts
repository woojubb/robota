/**
 * A host admission for tests: a gate that can be closed and reopened, counts the permits in
 * flight, and records a permit released twice, which a real gate would count as work that never ended.
 */

export interface IActivityGate {
  enter(): (() => void) | undefined;
  /** Permits handed out and not yet released. */
  readonly active: number;
  /** Permits released more than once. */
  readonly doubleReleases: number;
  /** Permits handed out so far. */
  readonly entered: number;
  /** Times a permit was asked for and refused. */
  readonly refused: number;
  /** Every handed-out permit and every release, in order. */
  readonly trace: string[];
  close(): void;
  reopen(): void;
}

/** `onRelease` runs as each permit is released, before it stops counting as in flight. */
export function createActivityGate(open = true, onRelease?: () => void): IActivityGate {
  let isOpen = open;
  let active = 0;
  let doubleReleases = 0;
  let entered = 0;
  let refused = 0;
  const trace: string[] = [];
  return {
    enter() {
      if (!isOpen) {
        refused += 1;
        return undefined;
      }
      active += 1;
      entered += 1;
      trace.push('enter');
      let released = false;
      return () => {
        if (released) {
          doubleReleases += 1;
          return;
        }
        released = true;
        onRelease?.();
        active -= 1;
        trace.push('release');
      };
    },
    get active() {
      return active;
    },
    get doubleReleases() {
      return doubleReleases;
    },
    get entered() {
      return entered;
    },
    get refused() {
      return refused;
    },
    trace,
    close() {
      isOpen = false;
    },
    reopen() {
      isOpen = true;
    },
  };
}
