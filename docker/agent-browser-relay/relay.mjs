import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { pathToFileURL } from 'node:url';

const SOCKET = '/run/renderer/http.sock';
const MAX_DOCUMENT = 12 * 1024 * 1024;
const MAX_RESULT = 160_000;
const JSON_TYPE = 'application/json';

async function bounded(stream, max) {
  if (Number(stream.headers['content-length']) > max) return;
  const chunks = [];
  let length = 0;
  for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > max) return;
    chunks.push(chunk);
  }
  if (stream.complete && length) return Buffer.concat(chunks, length);
}

// The fixed socket and path are independent of the document. Only the renderer interprets its fields.
function render(socketPath, body, signal) {
  return new Promise((resolve, reject) => {
    const call = request({
      socketPath,
      method: 'POST',
      path: '/render',
      agent: false,
      headers: { 'content-type': JSON_TYPE },
      signal,
    });
    call.on('error', reject);
    call.once('response', (answer) => {
      if (answer.statusCode !== 200 || answer.headers['content-type'] !== JSON_TYPE) {
        answer.destroy();
        resolve();
        return;
      }
      bounded(answer, MAX_RESULT)
        .finally(() => answer.destroy())
        .then(resolve, reject);
    });
    call.end(body);
  });
}

export function createRelay(token, socketPath = SOCKET) {
  if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) throw new Error('Invalid relay credential');
  const expected = Buffer.from('Bearer ' + token);
  let busy = false;
  return createServer(
    { headersTimeout: 5000, requestTimeout: 10000, connectionsCheckingInterval: 1000 },
    async (input, output) => {
      const finish = (status, body = '{"error":"unavailable"}') => {
        if (!input.complete) input.resume();
        if (output.destroyed) return;
        output.writeHead(status, {
          'content-type': JSON_TYPE,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        output.end(body);
      };
      if (input.method !== 'POST' || input.url !== '/render') return finish(404);
      const given = Buffer.from(input.headers.authorization ?? '');
      if (
        input.headersDistinct.authorization?.length !== 1 ||
        given.length !== expected.length ||
        !timingSafeEqual(given, expected)
      )
        return finish(403);
      if (
        input.headersDistinct['content-type']?.length !== 1 ||
        input.headers['content-type'] !== JSON_TYPE ||
        input.headers['content-encoding'] !== undefined
      )
        return finish(415);
      if (busy) return finish(429);
      busy = true;
      const disconnect = new AbortController();
      output.once('close', () => disconnect.abort());
      try {
        const body = await bounded(input, MAX_DOCUMENT);
        if (!body) return finish(413);
        // A transport error may follow a successful click. Never replay a request.
        const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(15_000)]);
        signal.throwIfAborted();
        const result = await render(socketPath, body, signal);
        return result ? finish(200, result) : finish(502);
      } catch {
        return finish(502);
      } finally {
        busy = false;
      }
    },
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const token = readFileSync('/run/secrets/relay-token', 'utf8').replace(/\n$/u, '');
  createRelay(token).listen(8080, '0.0.0.0');
}
