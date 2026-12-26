/**
 * The CLI as a host starts it that owns the timer which bounds the waits of a mode that leaves, and
 * one resource of the run: the test that started this process holds both. The process says `limit`
 * each time it begins such a wait, first for the session and then for output its client has not
 * read, and `closing` when it comes to that resource, and goes on once told so.
 */
import { startCliEntry } from '../../cli-entry.js';

import type { IOpenRouterConnectionHost } from '../../startup/openrouter-connection-host.js';

const heldResource: IOpenRouterConnectionHost = {
  connect: () => Promise.reject(new Error('This host connects nothing.')),
  resolveCredential: (config) => Promise.resolve(config),
  getResolvedSecrets: () => [],
  shutdown: () =>
    new Promise<void>((resolve) => {
      process.once('message', () => resolve());
      process.send?.({ at: 'closing' });
    }),
};

void startCliEntry({
  environment: process.env,
  leaveTimer: (passLimit, delayMs) => {
    process.once('message', passLimit);
    process.send?.({ at: 'limit', delayMs });
    return () => void process.off('message', passLimit);
  },
  ...(process.env.HELD_RESOURCE === '1' ? { providerConnectionHost: heldResource } : {}),
});
