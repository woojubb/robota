import { mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { documentOf } from './render.mjs';
import { createSessions } from './sessions.mjs';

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
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const valid = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
    if ('release' in body || 'click' in body) {
      if (Object.keys(body).length !== 1) return { error: 400 };
      if (valid(body.release)) return { release: body.release };
      const click = body.click;
      if (
        !click ||
        !valid(click.handle) ||
        Object.keys(click).length !== 3 ||
        !Number.isInteger(click.x) ||
        !Number.isInteger(click.y)
      )
        return { error: 400 };
      return { click };
    }
    const document = documentOf(body);
    return document ? { document } : { error: 400 };
  } catch {
    return { error: 400 };
  }
}

/** Private container port. The caller authenticates and fetches the document before dispatch. */
export function createRenderer(now = Date.now) {
  const sessions = createSessions(now);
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
      let issued;
      response.once('close', () => {
        disconnected.abort();
        if (issued && !response.writableFinished) void sessions.release(issued).catch(() => {});
      });
      const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(12_000)]);
      try {
        const input = await readDocument(request);
        if (input.error) return finish(input.error);
        if (input.release) {
          await sessions.release(input.release);
          return finish(200, {});
        }
        const result = await sessions.run(input, signal);
        issued = result?.interaction?.handle;
        return result ? finish(200, result) : finish(422);
      } catch {
        // Browser and HTTP exceptions can contain page content and URLs.
        return finish(signal.aborted ? 504 : 502);
      } finally {
        busy = false;
      }
    },
  ).once('close', () => void sessions.close().catch(() => {}));
}

// Docker gives this disposable renderer two pipes for one connection. Keep the HTTP
// parser and all document limits identical to the managed service. Only HTTP goes to stdout.
function serveStdio(server) {
  const home = mkdtempSync(join(tmpdir(), 'browser-'));
  const socket = join(home, 'http.sock');
  process.once('exit', () => rmSync(home, { recursive: true, force: true }));
  // Bound even a stuck client or a browser that fails to close.
  setTimeout(() => process.exit(1), 180_000).unref();
  server.keepAliveTimeout = 55_000;
  server.maxConnections = 1;
  server.once('connection', () => unlinkSync(socket));
  server.listen(socket, () => {
    const bridge = connect(socket);
    const stop = () => bridge.destroy();
    bridge.once('error', stop);
    bridge.once('close', () => {
      process.stdin.pause();
      server.close();
      server.closeAllConnections();
    });
    process.stdin.once('error', stop);
    process.stdin.once('end', stop);
    process.stdout.once('error', stop);
    process.stdout.once('close', stop);
    process.stdin.pipe(bridge).pipe(process.stdout);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createRenderer();
  if (process.env.ROBOTA_RENDERER_STDIO === '1') serveStdio(server);
  else server.listen(8080, '0.0.0.0');
}
