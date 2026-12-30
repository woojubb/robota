import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import entry from './entry.mjs';

const credential = 'Bearer ' + 'a'.repeat(43);
const digest = createHash('sha256').update(credential).digest('hex');
const request = (authorization = credential, path = '/render') =>
  new Request('https://test.example' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization, cookie: 'not-for-relay' },
    body: '{}',
  });

test('the private service cannot be selected or reached by untrusted requests', async () => {
  const env = { RELAY_DIGEST: digest, RELAY: { fetch: assert.fail } };
  for (const input of [request(''), request('Bearer ' + 'b'.repeat(43)), request(credential, '/other'), request(credential, '/render?target=other')]) {
    assert.equal((await entry.fetch(input, env)).status, 403);
  }
  assert.equal((await entry.fetch(request(), {})).status, 403);
});

test('the tunnel receives one fixed route with no personal headers and cannot redirect it', async () => {
  const seen = [];
  const env = {
    RELAY_DIGEST: digest,
    RELAY: {
      async fetch(target, init) {
        seen.push([target, Object.fromEntries(new Headers(init.headers)), init.redirect, await new Response(init.body).text()]);
        return seen.length === 1
          ? Response.json({ page: 1 }, { headers: { 'set-cookie': 'private' } })
          : Response.redirect('https://other.example');
      },
    },
  };
  const page = await entry.fetch(request(), env);
  assert.equal(page.headers.get('set-cookie'), null);
  assert.deepEqual(await page.json(), { page: 1 });
  const blocked = await entry.fetch(request(), env);
  assert.equal(blocked.status, 502);
  assert.equal(blocked.headers.get('location'), null);
  assert.equal(seen.length, 2);
  for (const send of seen) {
    assert.deepEqual(send, [
      'http://relay:8080/render',
      { authorization: credential, 'content-type': 'application/json' },
      'manual',
      '{}',
    ]);
  }
});
