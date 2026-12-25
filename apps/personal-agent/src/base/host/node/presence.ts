/**
 * Keep a second agent from recovering work that another live agent still owns. Each agent holds a mark
 * of its own in the state folder for as long as it runs. An agent that stopped in order leaves a file in
 * its place that says so; one that ended any other way leaves its mark behind, which the next agent to
 * look turns into that file.
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { RefusedError } from '../../kernel/refused.js';
import { createStateFiles } from './state-files.js';

import type { IHeldLock } from '../host.js';
import type { IStateFilesOptions } from './state-files.js';

const refuse = (reason: string): RefusedError => new RefusedError(reason);
const OWNER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.live$/u;
const STOPPED = '.stopped';

export function createAgentPresence(
  stateDir: string,
  options: Pick<IStateFilesOptions, 'sleep'> = {},
) {
  const files = createStateFiles(join(stateDir, '.agent-presence'), options);
  const name = `${randomUUID()}.live`;
  let active: IHeldLock | undefined;
  const stoppedName = (id: string): string => `${id}${STOPPED}`;
  /** Whether that agent has ended; the mark of one that ended without saying so becomes the file that says it. */
  const markExited = (id: string): boolean => {
    try {
      if (!files.lockWasLeft(id)) return files.exists(stoppedName(id));
      files.create(stoppedName(id), '');
      files.removeLock(id, refuse);
      return true;
    } catch {
      return files.exists(stoppedName(id));
    }
  };
  /** Whether another agent may still run. Every mark is looked at, whatever the folder lists first. */
  const others = (): boolean => {
    try {
      const marks = files.locks().filter((entry) => entry !== name && entry.endsWith('.live'));
      return marks.filter((entry) => !markExited(entry)).length > 0;
    } catch {
      // An unobservable agent may still own a prompt.
      return true;
    }
  };
  /** One agent at a time starts up, or decides that it is alone. */
  const locked = files.lockWith('startup', {
    busy: 'Agent startup is busy; recover the state folder offline',
    unavailable: 'Agent startup cannot be locked',
    refuse,
    attempts: 100,
  });
  return {
    id: name,
    ownerExited(ownerId: string): boolean {
      if (!OWNER_ID.test(ownerId) || ownerId === name) return false;
      return markExited(ownerId);
    },
    stoppedOwners(): string[] {
      try {
        return files
          .list()
          .filter((entry) => entry.endsWith(STOPPED))
          .map((entry) => entry.slice(0, -STOPPED.length))
          .filter((entry) => OWNER_ID.test(entry));
      } catch {
        return [];
      }
    },
    forgetStopped(ownerId: string): void {
      if (OWNER_ID.test(ownerId)) files.remove(stoppedName(ownerId));
    },
    others,
    async enter(recover: () => Promise<unknown>): Promise<void> {
      if (active !== undefined) throw new Error('The agent is already attached');
      await locked(async () => {
        active = files.tryLock(name, refuse);
        if (active === undefined) throw refuse('The agent presence cannot be recorded');
        try {
          if (!others()) await recover();
        } catch (error) {
          active.release();
          active = undefined;
          throw error;
        }
      });
    },
    async whenAlone(work: () => Promise<void>): Promise<boolean> {
      return locked(async () => {
        if (others()) return false;
        await work();
        return true;
      });
    },
    close(retainEvidence = false): void {
      if (active === undefined) return;
      if (retainEvidence) files.create(stoppedName(name), '');
      active.release();
      active = undefined;
    },
  };
}
