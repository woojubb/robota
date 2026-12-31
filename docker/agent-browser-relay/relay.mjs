import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Agent, createServer, request } from 'node:http';
import { connect } from 'node:net';
import { pathToFileURL } from 'node:url';

const SOCKET = '/run/renderer/http.sock';
const MAX_DOCUMENT = 12 * 1024 * 1024;
const MAX_RESULT = 160_000;
const MAX_VIEWS = 10;
const IDLE_MS = 45_000;
const JSON_TYPE = 'application/json';
const validKey = (key) => typeof key === 'string' && /^[0-9a-f]{64}$/u.test(key);
const record = (value) => value && typeof value === 'object' && !Array.isArray(value);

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

// The trusted executor supplies the scope. Only the inner renderer request enters the container.
function envelope(bytes) {
  try {
    const value = JSON.parse(bytes);
    if (!record(value) || Object.keys(value).length !== 2 || !validKey(value.scope)) return;
    const payload = value.request;
    if (!record(payload)) return;
    let handle;
    if ('click' in payload || 'release' in payload) {
      if (Object.keys(payload).length !== 1) return;
      if ('click' in payload) {
        const click = payload.click;
        if (!record(click) || Object.keys(click).length !== 3 ||
          !Number.isInteger(click.x) || !Number.isInteger(click.y)) return;
        handle = click.handle;
      } else handle = payload.release;
      if (!validKey(handle)) return;
    } else if (typeof payload.url !== 'string' || typeof payload.html !== 'string' ||
      !Array.isArray(payload.assets) || !Number.isInteger(payload.offset)) return;
    return { scope: value.scope, handle, release: 'release' in payload, body: JSON.stringify(payload) };
  } catch {
    return;
  }
}

// Each accepted connection creates a fresh container. A lost connection ends that view.
// Even if the HTTP agent loses its idle socket, a click must never start another container.
function openView(socketPath, views, scope) {
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const view = {
    agent,
    close() {
      if (views.get(scope) !== view) return;
      views.delete(scope);
      clearTimeout(view.timer);
      agent.destroy();
    },
  };
  agent.createConnection = (_options, done) => {
    if (view.socket) return void done(new Error('Closed view'));
    view.socket = connect(socketPath).once('close', view.close);
    return view.socket;
  };
  views.set(scope, view);
  return view;
}

function render(agent, body, signal) {
  return new Promise((resolve, reject) => {
    const call = request({
      method: 'POST',
      path: '/render',
      agent,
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
      bounded(answer, MAX_RESULT).then(resolve, reject);
    });
    call.end(body);
  });
}

export function createRelay(token, socketPath = SOCKET, now = Date.now) {
  if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) throw new Error('Invalid relay credential');
  const expected = Buffer.from('Bearer ' + token);
  const views = new Map();
  let pending = 0;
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
      // Bound body buffering independently of the idle views still available for clicks.
      if (pending >= MAX_VIEWS) return finish(429);
      pending++;
      const disconnect = new AbortController();
      output.once('close', () => disconnect.abort());
      try {
        const bytes = await bounded(input, MAX_DOCUMENT);
        if (!bytes) return finish(413);
        const job = envelope(bytes);
        if (!job) return finish(400);
        const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(15_000)]);
        signal.throwIfAborted();
        const current = views.get(job.scope);
        if (current?.busy) return finish(429);
        if (current && current.expires <= now()) current.close();
        const active = views.get(job.scope);
        if (job.handle) {
          if (active?.handle !== job.handle) return finish(502);
        } else if (active || views.size >= MAX_VIEWS) return finish(429);

        const view = active ?? openView(socketPath, views, job.scope);
        view.busy = true;
        clearTimeout(view.timer);
        let retained = false;
        try {
          const result = await render(view.agent, job.body, signal);
          signal.throwIfAborted();
          if (!result) return finish(502);
          const frame = JSON.parse(result);
          if (!record(frame)) return finish(502);
          if ('interaction' in frame) {
            const handle = frame.interaction?.handle;
            if (job.release || !validKey(handle) || handle === job.handle ||
              'follow' in frame || view.socket.destroyed) return finish(502);
            view.handle = handle;
            view.expires = now() + IDLE_MS;
            view.timer = setTimeout(view.close, IDLE_MS);
            view.timer.unref();
            output.once('close', () => {
              if (!output.writableFinished) view.close();
            });
            retained = true;
          }
          return finish(200, result);
        } finally {
          view.busy = false;
          if (!retained) view.close();
        }
      } catch {
        // A transport error may follow a successful click. Never replay a request.
        return finish(502);
      } finally {
        pending--;
      }
    },
  ).once('close', () => {
    for (const view of views.values()) view.close();
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const token = readFileSync('/run/secrets/relay-token', 'utf8').replace(/\n$/u, '');
  createRelay(token).listen(8080, '0.0.0.0');
}
