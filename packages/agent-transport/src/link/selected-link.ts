import { openOwnerLink, openSpawnerLink } from './open-runtime-link.js';
import { requireTimerLimits } from '../timer-limits.js';

import type { Duplex } from 'node:stream';
import type { ILinkBinding, IOwnerHandover, SpawnerKey } from '@robota-sdk/agent-keyring';
import type { IOpenRuntimeLinkOptions, IOwnerRuntimeLinkClient, IRuntimeLinkClient } from './open-runtime-link.js';

interface ISelectedCarrier {
  readonly binding: ILinkBinding;
  /** A trusted carrier must validate the selected registration before connecting. */
  readonly openStream: (signal?: AbortSignal) => Promise<Duplex>;
  /** Cancels opening only, not a link successfully returned to the caller. */
  readonly signal?: AbortSignal;
  /**
   * How long the runtime has to admit the client, from the connected stream on; the range and the default
   * are the ones of `openOwnerLink`. One out of range is refused before a stream is opened.
   */
  readonly timeoutMs?: number;
}

async function openSelected<T extends IRuntimeLinkClient>(
  options: ISelectedCarrier,
  open: (stream: Duplex, limits: IOpenRuntimeLinkOptions) => Promise<T>,
): Promise<T> {
  const { signal, openStream, timeoutMs } = options;
  requireTimerLimits({ timeoutMs });
  const binding = { runtimeId: options.binding.runtimeId, generation: options.binding.generation };
  if (signal?.aborted) throw new Error('The owner link was cancelled.');
  let stream: Duplex | undefined;
  let rejectCancellation!: (error: Error) => void;
  const cancelled = new Promise<never>((_resolve, reject) => { rejectCancellation = reject; });
  void cancelled.catch(() => {});
  const abort = (): void => {
    stream?.destroy();
    rejectCancellation(new Error('The owner link was cancelled.'));
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    if (signal?.aborted) abort();
    const carrier = Promise.resolve(openStream(signal));
    void carrier.then((late) => { if (signal?.aborted) late.destroy(); }, () => {});
    stream = await Promise.race([carrier, cancelled]);
    if (signal?.aborted) { stream.destroy(); throw new Error('The owner link was cancelled.'); }
    const opening = open(stream, {
      expectedBinding: binding,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    void opening.then((late) => { if (signal?.aborted) late.close(); }, () => {});
    const link = await Promise.race([opening, cancelled]);
    if (signal?.aborted) { link.close(); throw new Error('The owner link was cancelled.'); }
    if (link.binding.runtimeId !== binding.runtimeId || link.binding.generation !== binding.generation) {
      link.close();
      throw new Error('The owner link binding differs from the selected runtime registration.');
    }
    return link;
  } catch (error) {
    stream?.destroy();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

/** Authenticate an owner link against a selected runtime start on a trusted carrier. */
export function openSelectedOwnerLink(options: ISelectedCarrier & { readonly handover: IOwnerHandover }): Promise<IOwnerRuntimeLinkClient> {
  return openSelected(options, (stream, limits) => openOwnerLink(stream, options.handover, limits));
}

/** Authenticate a spawner link against a selected runtime start on a trusted carrier. */
export function openSelectedSpawnerLink(options: ISelectedCarrier & { readonly spawnerKey: SpawnerKey; readonly instancePublicKey: Uint8Array }): Promise<IRuntimeLinkClient> {
  return openSelected(options, (stream, limits) => openSpawnerLink(stream, options.spawnerKey, options.instancePublicKey, limits));
}
