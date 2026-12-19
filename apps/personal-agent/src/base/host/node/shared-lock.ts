/** A bounded shared filesystem lock; unknown owners are never displaced. */
import { tryDirectoryLock } from './directory-lock.js';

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

export function createSharedLock(path: string, options: ISharedLockOptions) {
  return async <T>(work: () => Promise<T>): Promise<T> => {
    let held: { release(): void } | undefined;
    for (let attempt = 0; attempt <= options.attempts; attempt += 1) {
      held = tryDirectoryLock(path, options.refuse);
      if (held !== undefined) break;
      if (attempt === options.attempts) throw options.refuse(options.busy);
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    if (held === undefined) throw options.refuse(options.unavailable);
    try {
      return await work();
    } finally {
      held.release();
    }
  };
}
