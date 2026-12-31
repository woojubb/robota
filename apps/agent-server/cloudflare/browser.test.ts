import { describe, expect, it, vi } from 'vitest';

import { toBrowser } from './browser.js';
import { startWorker } from './stand-in.js';

const url = 'http://browser-render.internal/isolated/render';
const scope = 'a1'.repeat(32);
const headers = {
  'content-type': 'application/json',
  'x-robota-browser-scope': scope,
  authorization: 'Bearer current',
  cookie: 'private',
};
const send = (to = url, auth = headers.authorization) =>
  new Request(to, {
    method: 'POST',
    headers: { ...headers, authorization: auth },
    body: '{"html":"public page"}',
  });

describe('the private browser route', () => {
  it('rejects missing, malformed, duplicate and legacy placement before contacting either host', async () => {
    const render = vi.fn();
    for (const target of [url, 'http://browser-render.internal/isolated/test/render']) {
      for (const bad of [null, '', 'a'.repeat(63), 'G'.repeat(64), scope + ', ' + scope]) {
        const req = send(target);
        if (bad === null) req.headers.delete('x-robota-browser-scope');
        else req.headers.set('x-robota-browser-scope', bad);
        expect((await toBrowser(req, ['current'], render, render)).status).toBe(403);
      }
      const legacy = send(target.replace('/isolated/', '/'));
      expect((await toBrowser(legacy, ['current'], render, render)).status).toBe(403);
    }
    expect(render).not.toHaveBeenCalled();
  });

  it('routes independent tasks to distinct managed containers and never retries on exhaustion', async () => {
    const delivered: string[] = [];
    const { browser } = startWorker({ BROWSER: { delivered, renderStatuses: [200, 503, 200] } });
    const other = 'b2'.repeat(32);
    for (const [value, status] of [[scope, 200], [other, 502], [scope, 200]] as const) {
      const request = send(url, 'Bearer executor-token-0123456789');
      request.headers.set('x-robota-browser-scope', value);
      expect((await browser(request)).status).toBe(status);
    }
    expect(delivered).toEqual([`renderer-${scope}`, `renderer-${other}`, `renderer-${scope}`]);
  });

  it('exposes no browser endpoint at the gateway', async () => {
    const { fetch } = startWorker({ BROWSER: {} });
    const answer = await fetch('https://api.example/render', {
      method: 'POST',
      headers,
      body: '{}',
    });
    expect(answer.ok).toBe(false);
  });

  it('stops before dispatch and propagates an in-flight cancellation', async () => {
    const abort = new AbortController();
    const make = () =>
      new Request(url, { method: 'POST', headers, body: '{}', signal: abort.signal });
    const renderer = vi.fn(async (req: Request) => {
      abort.abort();
      expect(req.signal.aborted).toBe(true);
      return new Response(null, { status: 502 });
    });
    await toBrowser(make(), ['current'], renderer);
    expect((await toBrowser(make(), ['current'], renderer)).status).toBe(408);
    expect(renderer).toHaveBeenCalledOnce();
  });

  it('forwards only authenticated executor documents without caller credentials', async () => {
    const renderer = vi.fn(async (req: Request) => {
      expect(req.url).toBe('http://renderer.internal/render');
      expect(req.method).toBe('POST');
      expect([...req.headers.keys()]).toEqual(['content-type']);
      expect(await req.json()).toEqual({ html: 'public page' });
      return new Response('{}', { headers: { 'set-cookie': 'not-for-the-host' } });
    });
    for (const request of [
      send(url, 'Bearer stranger'),
      send(url + '?redirect=1'),
      send('https://public.example/render'),
      new Request(url, { headers }),
      new Request(url, { headers: { ...headers, 'content-type': 'text/plain' }, method: 'POST' }),
    ])
      expect((await toBrowser(request, ['current'], renderer)).status).toBe(403);
    expect((await toBrowser(send(), ['current'])).status).toBe(403);
    expect(renderer).not.toHaveBeenCalled();
    const result = await toBrowser(send(), ['new', 'current'], renderer);
    expect(renderer).toHaveBeenCalledOnce();
    expect(await result.json()).toEqual({});
    expect(result.headers.get('set-cookie')).toBeNull();
    expect(result.headers.get('cache-control')).toBe('no-store');
  });
});
