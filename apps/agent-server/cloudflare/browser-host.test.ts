import { expect, it, vi } from 'vitest';

import { testBrowserGrant, testRenderer } from './browser-host.js';
import { toBrowser } from './browser.js';

const env = {
  TEST_BROWSER_ACCESS: 'x'.repeat(43),
  TEST_BROWSER_TOKEN: 'y'.repeat(43),
  TEST_BROWSER_ORIGIN: 'https://origin.example',
};
const url = 'http://browser-render.internal/isolated/test/render';
const scope = '9c'.repeat(32);
const send = (path = url, auth = 'Bearer executor') =>
  new Request(path, {
    method: 'POST',
    headers: { authorization: auth, 'content-type': 'application/json', cookie: 'private', 'x-robota-browser-scope': scope },
    body: '{"html":"checked"}',
  });

it('requires independent application permission and a configured service before admission', async () => {
  const request = (key: string, method = 'PUT') =>
    new Request('https://api.example/v1/runs/job', {
      method,
      headers: { 'x-robota-browser-access': key },
    });
  const key = env.TEST_BROWSER_ACCESS;
  expect(await testBrowserGrant(request(key), env)).toBe(true);
  expect(await testBrowserGrant(request(key, 'POST'), env)).toBe(false);
  expect(await testBrowserGrant(request(env.TEST_BROWSER_TOKEN), env)).toBe(false);
  for (const change of [
    { TEST_BROWSER_ACCESS: '' },
    { TEST_BROWSER_TOKEN: key },
    { TEST_BROWSER_TOKEN: '' },
    { TEST_BROWSER_ORIGIN: 'http://origin.example' },
    { TEST_BROWSER_ORIGIN: 'https://auth@origin.example' },
    { TEST_BROWSER_ORIGIN: 'https://origin.example/other' },
  ]) {
    expect(await testBrowserGrant(request(key), { ...env, ...change })).toBe(false);
    expect(testRenderer({ ...env, ...change })).toBeUndefined();
  }
});

it('forwards only the checked document and a distinct relay credential with redirects disabled', async () => {
  const managed = vi.fn();
  const relay = testRenderer(env, async (target, init) => {
    expect(target).toBe('https://origin.example/render');
    expect(init?.redirect).toBe('manual');
    expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
      authorization: 'Bearer ' + env.TEST_BROWSER_TOKEN,
      'content-type': 'application/json',
    });
    const wire = new Request(target, init);
    expect(await wire.json()).toEqual({ scope, request: { html: 'checked' } });
    return Response.json({ page: 1 }, { headers: { 'set-cookie': 'hidden' } });
  });
  const result = await toBrowser(send(), ['executor'], managed, relay);
  expect(result.status).toBe(200);
  expect(result.headers.has('set-cookie')).toBe(false);
  expect(await result.json()).toEqual({ page: 1 });
  expect(managed).not.toHaveBeenCalled();
});

it('bounds the test envelope including the routing value and counts UTF-8 bytes', async () => {
  const forward = vi.fn(async () => Response.json({}));
  const relay = testRenderer(env, forward);
  const prefix = JSON.stringify({ scope, request: { html: '' } });
  const room = 12 * 1024 * 1024 - Buffer.byteLength(prefix);
  const filled = 'a'.repeat(room - 3) + '\u20ac';
  for (const extra of ['', 'x']) {
    const req = new Request(url, {
      headers: send().headers,
      method: 'POST',
      body: JSON.stringify({ html: filled + extra }),
    });
    expect((await toBrowser(req, ['executor'], undefined, relay)).status).toBe(extra ? 502 : 200);
  }
  expect(forward).toHaveBeenCalledOnce();
});

it('fails closed on a missing test host, failed request or redirect without a managed retry', async () => {
  const managed = vi.fn();
  const failed = vi.fn(async () => Response.redirect('https://other.example'));
  const relay = testRenderer(env, failed);
  for (const req of [send(url + '?test'), send(url, 'Bearer wrong')])
    expect((await toBrowser(req, ['executor'], managed, relay)).status).toBe(403);
  expect((await toBrowser(send(), ['executor'], managed)).status).toBe(403);
  expect((await toBrowser(send(), ['executor'], managed, relay)).status).toBe(502);
  expect(failed).toHaveBeenCalledOnce();
  const lost = testRenderer(env, async () => { throw Error('not for a response'); });
  const answer = await toBrowser(send(), ['executor'], managed, lost);
  expect(answer.status).toBe(502);
  expect(await answer.text()).toBe('');
  expect(managed).not.toHaveBeenCalled();
});
