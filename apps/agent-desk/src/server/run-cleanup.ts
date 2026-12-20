import { PlatformApiError, type PlatformClient } from '@robota-sdk/agent-platform/client';

import type { TRemoteStore } from './store';

const BATCH = 8;
const STOPPING_PAUSE_MS = 10_000;
const RETRY_PAUSE_MS = 60_000;
const MAX_RETRY_PAUSE_MS = 60 * 60_000;

/** The queue holds run IDs only. A lost acknowledgement is harmless because deletion is idempotent. */
export async function cleanRunDeletions(
  store: Pick<TRemoteStore, 'dueRunDeletions' | 'ackRunDeletion' | 'retryRunDeletion'>,
  platform: Pick<PlatformClient, 'deleteRun'>,
  now: () => number,
  log: (event: string, detail: Record<string, unknown>) => void,
): Promise<void> {
  const due = await store.dueRunDeletions(now(), BATCH);
  for (const { id, attempts } of due) {
    try {
      const result = await platform.deleteRun(id);
      if (result.stopping === 0 && !result.more) {
        await store.ackRunDeletion(id);
        continue;
      }
      await store.retryRunDeletion(id, now() + STOPPING_PAUSE_MS);
    } catch (error) {
      log('run deletion delayed', {
        ...(error instanceof PlatformApiError
          ? { code: error.code, status: error.status }
          : { code: 'unavailable' }),
      });
      const delay = Math.min(RETRY_PAUSE_MS * 2 ** Math.min(attempts, 6), MAX_RETRY_PAUSE_MS);
      await store.retryRunDeletion(id, now() + delay);
    }
  }
}
