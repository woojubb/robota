/** A bounded wait for a lock that another agent holds, or may hold: it is never taken from one. */
import type { IHeldLock } from '../host.js';
import type { TRefuse } from '../../kernel/refused.js';

export interface ISharedLockOptions {
  /** What the person is told when the lock stays held by another agent for the whole wait. */
  readonly busy: string;
  /** What the person is told when the lock cannot be made at all. */
  readonly unavailable: string;
  readonly refuse: TRefuse;
  /** How many times the lock is tried, 50 ms apart, before it is called busy. */
  readonly attempts: number;
}

/** Runs each piece of work while holding the lock that `take` gives, once it gives one. */
export function createSharedLock(take: () => IHeldLock | undefined, options: ISharedLockOptions) {
  return async <T>(work: () => Promise<T>): Promise<T> => {
    let held: IHeldLock | undefined;
    for (let attempt = 0; held === undefined; attempt += 1) {
      try {
        held = take();
      } catch {
        throw options.refuse(options.unavailable);
      }
      if (held !== undefined) break;
      if (attempt === options.attempts) throw options.refuse(options.busy);
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    try {
      return await work();
    } finally {
      held.release();
    }
  };
}
