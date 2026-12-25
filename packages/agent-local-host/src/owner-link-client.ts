import { openSelectedOwnerLink, openSelectedSpawnerLink } from '@robota-sdk/agent-transport/link';

import { openRegisteredControlStream } from './supervised-control-carrier.js';
import { withinDeadline } from './within-deadline.js';

import type { IOwnerHandover, SpawnerKey } from '@robota-sdk/agent-keyring';
import type { IOwnerRuntimeLinkClient, IRuntimeLinkClient } from '@robota-sdk/agent-transport/link';

interface IRegistration {
  readonly root: string;
  readonly id: string;
  readonly generation: string;
  /** Cancels opening the connection, not a successfully handed-over link. */
  readonly signal?: AbortSignal;
  /**
   * Ends the wait for the connection, and in `openPreparedOwnerLink` each step behind the link, in
   * place of their defaults. The handshake of the link keeps its own limit. An opening undoes nothing,
   * so it is never a cleanup.
   */
  readonly deadline?: AbortSignal | undefined;
}

/** Prove the selected runtime's certificate and binding before sending an owner proof. */
export async function openRegisteredOwnerLink(options: IRegistration & { readonly handover: IOwnerHandover }): Promise<IOwnerRuntimeLinkClient> {
  const { root, id, generation, signal, deadline, handover } = options;
  return openSelectedOwnerLink({ binding: { runtimeId: id, generation }, handover,
    openStream: (openingSignal) => openRegisteredControlStream(root, id, generation, openingSignal, { deadline }),
    ...(signal ? { signal } : {}) });
}

/**
 * A new owner either joins a live client set or retires every grant from a previous owner epoch. Each
 * step of that has five seconds, or until the caller's deadline.
 */
export async function openPreparedOwnerLink(options: IRegistration & { readonly handover: IOwnerHandover }): Promise<{
  readonly link: IOwnerRuntimeLinkClient;
  readonly grantNeeded: boolean;
}> {
  const first = await openRegisteredOwnerLink(options);
  const within = <T>(step: Promise<T>): Promise<T> =>
    withinDeadline(step, { deadline: options.deadline, defaultMs: 5_000, expired: 'Secure owner barrier timed out.' });
  try {
    const membership = await within(first.control({ command: 'custody-membership', fields: {} }));
    if (membership.status !== 'membership' || typeof membership.unlocked !== 'boolean' ||
        !Number.isSafeInteger(membership.attachedOwners) || Number(membership.attachedOwners) < 0 ||
        !Number.isSafeInteger(membership.epoch)) {
      throw new Error('The secure runtime did not prove its active client set.');
    }
    if (membership.unlocked && Number(membership.attachedOwners) > 0) {
      return { link: first, grantNeeded: false };
    }
    await within(first.lock('fault'));
    first.revokeToCleanup();
    first.close();
    await within(first.closed);
  } catch (error) {
    first.revokeToCleanup();
    first.close();
    throw error;
  }
  if (options.signal?.aborted) throw new Error('The owner opening was cancelled.');
  const link = await openRegisteredOwnerLink(options);
  return { link, grantNeeded: true };
}

/** Prove the exchanged instance key and selected binding before sending a spawner proof. */
export async function openRegisteredSpawnerLink(options: IRegistration & { readonly spawnerKey: SpawnerKey; readonly instancePublicKey: Uint8Array }): Promise<IRuntimeLinkClient> {
  const { root, id, generation, signal, deadline, spawnerKey, instancePublicKey } = options;
  return openSelectedSpawnerLink({ binding: { runtimeId: id, generation }, spawnerKey, instancePublicKey,
    openStream: (openingSignal) => openRegisteredControlStream(root, id, generation, openingSignal, { deadline }),
    ...(signal ? { signal } : {}) });
}
