import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

import { documentOf, render } from './render.mjs';

const MAX_BODY = 12 * 1024 * 1024;

async function readDocument(request) {
  if (Number(request.headers['content-length']) > MAX_BODY) return { error: 413 };
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BODY) return { error: 413 };
    chunks.push(chunk);
  }
  try {
    const document = documentOf(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    return document ? { document } : { error: 400 };
  } catch {
    return { error: 400 };
  }
}

/** Private container port. The caller authenticates and fetches the document before dispatch. */
export function createRenderer() {
  let busy = false;
  return createServer(
    { headersTimeout: 5000, requestTimeout: 10000, connectionsCheckingInterval: 1000 },
    async (request, response) => {
      const finish = (status, result = { error: 'unavailable' }) => {
        if (!request.complete) request.resume();
        if (response.destroyed) return;
        response.writeHead(status, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        response.end(JSON.stringify(result));
      };
      if (request.url !== '/render' || request.method !== 'POST') return finish(404);
      if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json')
        return finish(415);
      if (busy) return finish(429);
      busy = true;
      const disconnected = new AbortController();
      response.once('close', () => disconnected.abort());
      const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(12_000)]);
      try {
        const { document, error } = await readDocument(request);
        if (error) return finish(error);
        const result = await render(document, signal);
        return result ? finish(200, result) : finish(422);
      } catch {
        // Browser and HTTP exceptions can contain page content and URLs.
        return finish(signal.aborted ? 504 : 502);
      } finally {
        busy = false;
      }
    },
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  createRenderer().listen(8080, '0.0.0.0');
