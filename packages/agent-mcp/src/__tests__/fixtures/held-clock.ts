import { request as httpRequest } from 'node:http';
import { Readable } from 'node:stream';

import { vi } from 'vitest';

/**
 * Holds the clock, so a deadline passes only when the test advances it, and returns the `fetch` that
 * reaches a fixture server meanwhile. The held clock is the global `setTimeout`, and undici, behind
 * both the built-in `fetch` and the pinned one, ticks on that too and keeps its timer between tests.
 * This one goes through `node:http`, whose timers are its own.
 */
export function holdClock(): typeof globalThis.fetch {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  return nodeHttpFetch;
}

const nodeHttpFetch: typeof globalThis.fetch = (input, init) =>
  new Promise((resolve, reject) => {
    const request = httpRequest(
      String(input),
      {
        method: init?.method ?? 'GET',
        headers: Object.fromEntries(new Headers(init?.headers)),
        agent: false,
        ...(init?.signal ? { signal: init.signal } : {}),
      },
      (answer) => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(answer.headers))
          headers.set(name, String(value));
        const body = Readable.toWeb(answer) as ReadableStream<Uint8Array>;
        resolve(new Response(body, { status: answer.statusCode ?? 0, headers }));
      },
    );
    request.on('error', reject);
    request.end(init?.body as string | undefined);
  });
