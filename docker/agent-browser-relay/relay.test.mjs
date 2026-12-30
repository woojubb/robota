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
const body = JSON.stringify({ release: '0'.repeat(64) });

async function fixture(t, answer) {
  const home = await mkdtemp(join(tmpdir(), 'relay-'));
  const path = join(home, 's');
  const received = [];
  const renderer = createServer(async (req, res) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    received.push({
      path: req.url,
      method: req.method,
      headers: req.headers,
      body: Buffer.concat(parts).toString(),
    });
    res.setHeader('content-type', 'application/json');
    answer(res);
  });
  const relay = createRelay(token, path);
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
    renderer,
    url,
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
  assert.equal(call.body, body);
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

test('allows only one in-flight request and propagates cancellation to the socket', async (t) => {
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
