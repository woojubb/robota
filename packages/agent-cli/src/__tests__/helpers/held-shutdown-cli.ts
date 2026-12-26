/**
 * The CLI as a host starts it that owns the timer which bounds the waits of a mode that leaves, and
 * one resource of the run: the test that started this process holds both. The process says `limit`
 * each time it begins such a wait, first for the session and then for output its client has not
 * read, and `closing` when it comes to that resource, and goes on once told so. Asked to, it writes
 * more on stderr than a pipe holds when the first of these waits begins, before it says so.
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

const MORE_THAN_A_PIPE_HOLDS = 1 << 20;
let unsaid = process.env.FULL_STDERR === '1' ? `${'.'.repeat(MORE_THAN_A_PIPE_HOLDS)}\n` : '';

void startCliEntry({
  environment: process.env,
  leaveTimer: (passLimit, delayMs) => {
    process.once('message', passLimit);
    if (unsaid !== '') process.stderr.write(unsaid);
    unsaid = '';
    process.send?.({ at: 'limit', delayMs });
    return () => void process.off('message', passLimit);
  },
  ...(process.env.HELD_RESOURCE === '1' ? { providerConnectionHost: heldResource } : {}),
});
