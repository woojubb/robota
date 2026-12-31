import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createRelay } from './relay.mjs';

const token = 'x'.repeat(43);
const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
const scopeA = 'a'.repeat(64);
const scopeB = 'b'.repeat(64);
const handleA = '1'.repeat(64);
const handleB = '2'.repeat(64);
const document = { url: 'https://fixture.invalid/', html: '<p>Fixture</p>', offset: 0, assets: [] };
const envelope = (scope, payload = document) => JSON.stringify({ scope, request: payload });
const action = (handle) => ({ click: { handle, x: 1, y: 2 } });
const frame = (handle) => JSON.stringify({ interaction: { handle } });
const body = envelope(scopeA);

async function fixture(t, answer, now) {
  const home = await mkdtemp(join(tmpdir(), 'relay-'));
  const path = join(home, 's');
  const received = [];
  const renderer = createServer(async (req, res) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    received.push({
      socket: req.socket,
      path: req.url,
      method: req.method,
      headers: req.headers,
      body: Buffer.concat(parts).toString(),
    });
    res.setHeader('content-type', 'application/json');
    answer(res, JSON.parse(received.at(-1).body));
  });
  const sockets = [];
  renderer.on('connection', (socket) => sockets.push(socket));
  renderer.keepAliveTimeout = 55_000;
  const relay = createRelay(token, path, now);
  t.after(async () => {
    for (const server of [relay, renderer]) {
      server.closeAllConnections();
      if (server.listening) await new Promise((done) => server.close(done));
    }
    await rm(home, { recursive: true, force: true });
  });
  renderer.listen(path);
  await once(renderer, 'listening');
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  const url = 'http://127.0.0.1:' + relay.address().port;
  return {
    received,
    sockets,
    renderer,
    url,
    post: (scope, payload) => fetch(url + '/render', {
      method: 'POST', headers, body: envelope(scope, payload),
    }),
    send: (config = {}, route = '/render') =>
      fetch(url + route, { method: 'POST', headers, body, redirect: 'manual', ...config }),
  };
}

test('requires one complete base64url credential at startup', () => {
  for (const invalid of [
    '',
    token.slice(1),
    token + 'x',
    token + '\n',
    ' '.repeat(43),
    '/'.repeat(43),
  ])
    assert.throws(() => createRelay(invalid), /Invalid relay credential/u);
});

test('only authenticated documents reach the socket and headers never cross in either direction', async (t) => {
  const { send, received } = await fixture(t, (res) => {
    res.setHeader('Set-Cookie', 'private');
    res.end('{}');
  });
  assert.equal((await send({ method: 'PUT' })).status, 404);
  assert.equal((await send({}, '/render?next=elsewhere')).status, 404);
  for (const authorization of [
    '',
    'Bearer ' + token.slice(1),
    'Bearer ' + 'X'.repeat(43),
    'Basic ' + token,
  ])
    assert.equal((await send({ headers: { ...headers, authorization } })).status, 403);
  assert.equal((await send({ headers: { ...headers, 'content-type': 'text/html' } })).status, 415);
  assert.equal((await send({ headers: { ...headers, 'content-encoding': 'gzip' } })).status, 415);
  assert.equal(received.length, 0);
  const response = await send({
    headers: { ...headers, cookie: 'private', 'x-platform': 'secret' },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), {});
  assert.equal(received.length, 1);
  const [call] = received;
  assert.equal(call.path, '/render');
  assert.equal(call.method, 'POST');
  assert.deepEqual(JSON.parse(call.body), document);
  assert.equal(call.headers['content-type'], 'application/json');
  assert.equal(call.headers.authorization, undefined);
  assert.equal(call.headers.cookie, undefined);
  assert.equal(call.headers['x-platform'], undefined);
});

test('rejects duplicate credentials and oversized chunked documents before dispatch', async (t) => {
  const { received, url } = await fixture(t, (res) => res.end('{}'));
  for (const duplicate of [true, false]) {
    const req = request(url + '/render', {
      method: 'POST',
      headers: duplicate
        ? { ...headers, authorization: [headers.authorization, headers.authorization] }
        : headers,
    });
    const answer = once(req, 'response');
    if (!duplicate) req.write(Buffer.alloc(12 * 1024 * 1024));
    req.end(body);
    const [response] = await answer;
    assert.equal(response.statusCode, duplicate ? 403 : 413);
    response.resume();
  }
  assert.equal(received.length, 0);
});

test('mutes renderer errors and redirects and never repeats a failed request', async (t) => {
  const replies = [
    (res) => res.writeHead(307, { location: '/elsewhere' }).end('private'),
    (res) => res.writeHead(422).end('private'),
    (res) => res.writeHead(200, { 'content-type': 'text/plain' }).end('private'),
    (res) => {
      res.write('a'.repeat(160_000));
      res.end('b');
    },
    (res) => res.destroy(),
  ];
  const { send, received, renderer } = await fixture(t, (res) => replies[received.length - 1](res));
  for (let i = 0; i < replies.length; i++) {
    const response = await send();
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: 'unavailable' });
    assert.equal(response.headers.get('location'), null);
    assert.equal(received.length, i + 1);
  }
  await new Promise((done) => renderer.close(done));
  assert.equal((await send()).status, 502);
});

test('allows only one in-flight request per scope and propagates cancellation to the socket', async (t) => {
  const started = Promise.withResolvers();
  const cancelled = Promise.withResolvers();
  const { send, received } = await fixture(t, (res) => {
    res.once('close', cancelled.resolve);
    started.resolve();
  });
  const controller = new AbortController();
  const pending = send({ signal: controller.signal });
  await started.promise;
  assert.equal((await send()).status, 429);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await cancelled.promise;
  assert.equal(received.length, 1);
});

test('refuses missing, invalid and ambiguous scopes before allocating any container', async (t) => {
  const { send, sockets } = await fixture(t, assert.fail);
  for (const invalid of [
    'invalid', '{}', '[]', 'null', JSON.stringify(document), envelope(null),
    envelope(scopeA.slice(1)), envelope(scopeB.toUpperCase()), envelope([scopeA]),
    JSON.stringify({ scope: scopeA, request: document, socket: '/bad' }),
    ...[null, [], {}, { click: {} }, { release: null }, { click: [], release: handleA },
      { ...document, release: handleA }, { ...action(handleA), html: 'another page' },
      { click: { ...action(handleA).click, x: 'x' } }].map((item) => envelope(scopeA, item)),
  ]) assert.equal((await send({ body: invalid })).status, 400);
  assert.equal((await send({ body: envelope(scopeB, action(handleA)) })).status, 502);
  assert.equal(sockets.length, 0);
});

test('isolates concurrent opens, rejects crossed actions and consumes only a matching handle', async (t) => {
  const replies = new Map();
  const opened = Promise.withResolvers();
  const { post, received, sockets } = await fixture(t, (res, payload) => {
    if (payload.html) {
      replies.set(payload.html, res);
      if (replies.size === 2) opened.resolve();
    } else if (payload.click) res.end(frame('3'.repeat(64)));
    else res.end('{}');
  });
  const pendingA = post(scopeA, { ...document, html: 'first' });
  const pendingB = post(scopeB, { ...document, html: 'second' });
  await opened.promise;
  assert.equal(sockets.length, 2);
  const socketA = replies.get('first').socket;
  const socketB = replies.get('second').socket;
  assert.notEqual(socketA, socketB);
  const closes = Promise.all([once(socketA, 'close'), once(socketB, 'close')]);
  replies.get('second').end(frame(handleB));
  replies.get('first').end(frame(handleA));
  assert.equal((await (await pendingA).json()).interaction.handle, handleA);
  assert.equal((await (await pendingB).json()).interaction.handle, handleB);
  assert.equal((await post(scopeA)).status, 429);
  assert.equal((await post(scopeA, action(handleB))).status, 502);
  assert.equal((await post(scopeB, { release: handleA })).status, 502);
  assert.equal(received.length, 2);
  assert.equal((await post(scopeA, action(handleA))).status, 200);
  assert.equal(received.at(-1).socket, socketA);
  assert.equal((await post(scopeA, action(handleA))).status, 502);
  assert.equal((await post(scopeB, { release: handleB })).status, 200);
  assert.equal(received.at(-1).socket, socketB);
  assert.equal((await post(scopeA, { release: '3'.repeat(64) })).status, 200);
  assert.equal(received.at(-1).socket, socketA);
  await closes;
  assert.equal((await post(scopeB, action(handleB))).status, 502);
  assert.equal(sockets.length, 2);
  assert.equal(received.length, 5);
});

test('replaces the container after a checked link and after a plain view', async (t) => {
  const { post, received, sockets } = await fixture(t, (res) => {
    if (received.length === 1) res.end(frame(handleA));
    else if (received.length === 2) res.end(JSON.stringify({ follow: document.url }));
    else res.end('{}');
  });
  assert.equal((await post(scopeA)).status, 200);
  const closed = once(received[0].socket, 'close');
  assert.equal((await post(scopeA, action(handleA))).status, 200);
  await closed;
  assert.equal((await post(scopeA, action(handleA))).status, 502);
  assert.equal((await post(scopeA)).status, 200);
  assert.equal((await post(scopeA)).status, 200);
  assert.equal(sockets.length, 3);
  assert.equal(received[0].socket, received[1].socket);
  assert.notEqual(received[1].socket, received[2].socket);
  assert.notEqual(received[2].socket, received[3].socket);
});

test('limits simultaneous retained views and immediately frees a released slot', async (t) => {
  const { post, sockets } = await fixture(t, (res, payload) =>
    res.end(payload.release ? '{}' : frame(handleA)));
  const scopes = Array.from({ length: 10 }, (_, i) => String(i).repeat(64));
  for (const scope of scopes) assert.equal((await post(scope)).status, 200);
  assert.equal((await post(scopeB)).status, 429);
  assert.equal(sockets.length, 10);
  assert.equal((await post(scopes[0], { release: handleA })).status, 200);
  assert.equal((await post(scopeB)).status, 200);
  assert.equal(sockets.length, 11);
});

test('expired handles cannot reach a retained renderer even before the timer runs', async (t) => {
  let now = 1000;
  const { post, sockets, received } = await fixture(t, (res) => res.end(frame(handleA)), () => now);
  assert.equal((await post(scopeA)).status, 200);
  const closed = once(sockets[0], 'close');
  now += 45_000;
  assert.equal((await post(scopeA, action(handleA))).status, 502);
  await closed;
  assert.equal(received.length, 1);
  assert.equal(sockets.length, 1);
});

test('a lost socket or failed click cannot allocate a replacement container or replay an action', async (t) => {
  const { post, sockets, received } = await fixture(t, (res, payload) =>
    payload.click ? res.destroy() : res.end(frame(handleA)));
  assert.equal((await post(scopeA)).status, 200);
  const closed = once(sockets[0], 'close');
  sockets[0].destroy();
  await closed;
  assert.equal((await post(scopeA, action(handleA))).status, 502);
  assert.equal(sockets.length, 1);
  assert.equal((await post(scopeB)).status, 200);
  assert.equal((await post(scopeB, action(handleA))).status, 502);
  assert.equal((await post(scopeB, action(handleA))).status, 502);
  assert.equal(received.length, 3);
  assert.equal(sockets.length, 2);
});

test('a click cannot make its spent handle valid again', async (t) => {
  const { post, sockets, received } = await fixture(t, (res) => res.end(frame(handleA)));
  assert.equal((await post(scopeA)).status, 200);
  const closed = once(sockets[0], 'close');
  assert.equal((await post(scopeA, action(handleA))).status, 502);
  await closed;
  assert.equal((await post(scopeA, action(handleA))).status, 502);
  assert.equal(received.length, 2);
  assert.equal(sockets.length, 1);
});
