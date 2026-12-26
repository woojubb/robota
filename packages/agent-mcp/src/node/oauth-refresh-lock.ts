/**
 * The Node refresh lock: one holder per credential across the processes that share its directory.
 * A refresh holds the credential's marker, a file its holder keeps locked, so a holder that was
 * killed is out of the way at once and one that runs is never displaced.
 */

import { requireTimerLimit } from '@robota-sdk/agent-core';
import { createProcessMarkers } from '@robota-sdk/agent-os/node-lock';

import { MCPOAuthError } from '../client/oauth/errors.js';
import { credentialKeyDigest } from './oauth-file-store.js';

import type { IMCPOAuthRefreshLock } from '../client/oauth/refresh-lock.js';

/** Both are whole milliseconds a timer can hold; any other value is refused when the lock is made. */
export interface IFileOAuthRefreshLockOptions {
  /** How long a refresh waits for another holder before it fails with `lock-timeout`. */
  readonly timeoutMs?: number;
  /** How long it waits between two attempts. */
  readonly pollMs?: number;
}

const DEFAULT_TIMEOUT_MS = 90_000;
const DEFAULT_POLL_MS = 50;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) return reject(new MCPOAuthError('cancelled'));
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new MCPOAuthError('cancelled'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * A refresh lock whose markers stand in `directory`, beside the credential files or apart from them.
 * A refresh waits while the marker has a holder that is alive, or one that cannot be checked from
 * here (a marker of another machine, or a file that is no marker), and fails with `lock-timeout`
 * when that outlasts `timeoutMs`.
 */
export function createFileOAuthRefreshLock(
  directory: string,
  options: IFileOAuthRefreshLockOptions = {},
): IMCPOAuthRefreshLock {
  const timeoutMs = requireTimerLimit('timeoutMs', options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const pollMs = requireTimerLimit('pollMs', options.pollMs ?? DEFAULT_POLL_MS);
  const markers = createProcessMarkers(directory);

  return {
    withLock: async (key, critical, signal) => {
      const name = credentialKeyDigest(key);
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        if (signal?.aborted === true) throw new MCPOAuthError('cancelled');
        let acquired: ReturnType<typeof markers.acquire>;
        try {
          acquired = markers.acquire(name);
        } catch {
          throw new MCPOAuthError('store-failed');
        }
        if (acquired.status === 'acquired') {
          try {
            return await critical();
          } finally {
            acquired.handle.release();
          }
        }
        if (Date.now() >= deadline) throw new MCPOAuthError('lock-timeout');
        await sleep(pollMs, signal);
      }
    },
  };
}
