import { describe, expect, it, vi } from 'vitest';

import { toBrowser } from './browser.js';
import { startWorker } from './stand-in.js';

const url = 'http://browser-render.internal/render';
const headers = {
  'content-type': 'application/json',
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
