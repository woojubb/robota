/**
 * The personal agent's one place that builds conversation stores, and so the one place that states
 * how they seal.
 *
 * The local mode keeps conversations plain inside the owner-private state directory. Sealing them
 * with the keyring, as the CLI's secure mode does, is a separate decision this factory would make
 * for every store at once; no other module builds a store, so none can write plaintext beside
 * sealed files.
 */
import { join } from 'node:path';

import { decorateSessionStore } from '@robota-sdk/agent-framework';
import { createUserSessionStore } from '@robota-sdk/agent-framework/node';

import { withOwedRedactions } from './owed-redactions.js';
import { assertUnsealed } from '../unit/activity.js';

import type { IInteractiveSessionStore } from '@robota-sdk/agent-framework';
import type { IOwedRedactions } from './owed-redactions.js';
import type { IUnitSeal } from '../unit/activity.js';

/**
 * `store`, with every write refused once the unit is sealed: a record saved, replaced or deleted after
 * the stop flushed the state would be neither flushed nor seen by the stop's last look. The stop's own
 * checkpoint comes before the seal. Reads, claims and everything else are the store's own.
 */
export function withSeal(
  store: IInteractiveSessionStore,
  seal: IUnitSeal,
): IInteractiveSessionStore {
  const saveDurable = store.saveDurable?.bind(store);
  const saveRestoreTransaction = store.saveRestoreTransaction?.bind(store);
  const importHeld = store.importHeld?.bind(store);
  return decorateSessionStore(store, {
    save: (record, options) => {
      assertUnsealed(seal);
      store.save(record, options);
    },
    delete: (id) => {
      assertUnsealed(seal);
      store.delete(id);
    },
    ...(saveDurable !== undefined && {
      saveDurable: (record, options) => {
        assertUnsealed(seal);
        saveDurable(record, options);
      },
    }),
    ...(saveRestoreTransaction !== undefined && {
      saveRestoreTransaction: (record, options) => {
        assertUnsealed(seal);
        return saveRestoreTransaction(record, options);
      },
    }),
    ...(importHeld !== undefined && {
      importHeld: (id, token) => {
        assertUnsealed(seal);
        importHeld(id, token);
      },
    }),
  });
}

/**
 * The chats' store. A session this process runs passes `owed`, so that what a forget still owes it is
 * removed from each record it saves; a reader that only looks at records leaves it out.
 */
export function createPersonalSessionStore(
  stateDir: string,
  owed?: IOwedRedactions,
  seal?: IUnitSeal,
): IInteractiveSessionStore {
  const store = createUserSessionStore(join(stateDir, 'sessions'), { sealing: 'plain' });
  const cleaned = owed === undefined ? store : withOwedRedactions(store, owed);
  return seal === undefined ? cleaned : withSeal(cleaned, seal);
}

/**
 * Where goal runs keep their transcripts: the audit of what the agent did while the person was away.
 * Kept apart from the chats, so a run never appears in the chat list as a chat to continue.
 */
export function createPersonalGoalSessionStore(
  stateDir: string,
  owed?: IOwedRedactions,
  seal?: IUnitSeal,
): IInteractiveSessionStore {
  const store = createUserSessionStore(join(stateDir, 'goal-sessions'), { sealing: 'plain' });
  const cleaned = owed === undefined ? store : withOwedRedactions(store, owed);
  return seal === undefined ? cleaned : withSeal(cleaned, seal);
}
