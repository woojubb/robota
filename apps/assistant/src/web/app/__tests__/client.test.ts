import { afterEach, describe, expect, it, vi } from 'vitest';

import { PERSON_HEADER, TEMPORARY_SEARCH_TERMS } from '../../../shared/contract';
import { ask, callAs, readStart } from '../client';

describe('a request of the page', () => {
  afterEach(() => void vi.unstubAllGlobals());
  function sent() {
    const fetch = vi.fn(async (_path: string, _init: RequestInit) => Response.json({}));
    vi.stubGlobal('fetch', fetch);
    return () =>
      fetch.mock.calls.map(([path, { method, body, headers }]) => ({
        asked: `${method} ${path}`,
        body,
        named: new Headers(headers).get(PERSON_HEADER),
      }));
  }

  it('names the person the page was opened for, whoever is signed in by then', async () => {
    const requests = sent();
    const call = callAs('p1');
    await call('GET /export');
    await call('POST /shown', { body: { pos: 1 } });
    await readStart();
    expect(requests()).toMatchObject([
      { asked: 'GET /api/me/export', named: 'p1' },
      { asked: 'POST /api/me/shown', named: 'p1' },
      // This one tells who it is.
      { asked: 'GET /api/me/start', named: null },
    ]);
  });

  it('keeps a temporary query and agreement in the signed-in POST body', async () => {
    const requests = sent();
    const body = { query: 'quiet park', terms: TEMPORARY_SEARCH_TERMS };
    await callAs('p1')('POST /temporary-search', { body });
    expect(requests()).toEqual([
      { asked: 'POST /api/me/temporary-search', body: JSON.stringify(body), named: 'p1' },
    ]);
  });

  it('can finish a stop after pagehide without allowing a launch to outlive a page unload', async () => {
    const fetch = vi.fn(async (_path: string, _init: RequestInit) => Response.json({}));
    vi.stubGlobal('fetch', fetch);
    const call = callAs('p1');
    const control = 'example';
    await call('POST /remote-browser', {
      body: { action: 'start', url: 'https://example.org/', control },
    });
    await call('POST /remote-browser', { body: { action: 'stop', control } });
    expect(fetch.mock.calls.map(([path, init]) => [path, init.keepalive])).toEqual([
      ['/api/me/remote-browser', false],
      ['/api/me/remote-browser', true],
    ]);
    expect(new Headers(fetch.mock.calls[1]?.[1].headers).get(PERSON_HEADER)).toBe('p1');
  });

  it('always carries an object when it changes something, because browsers send an empty body else', async () => {
    const requests = sent();
    await callAs('p1')('POST /turns/:id/stop', { params: ['t 1'] });
    await ask('DELETE', '/session');
    await callAs('p1')('GET /agenda');
    expect(requests()).toMatchObject([
      { asked: 'POST /api/me/turns/t%201/stop', body: '{}' },
      { asked: 'DELETE /api/session', body: '{}' },
      { asked: 'GET /api/me/agenda', body: undefined },
    ]);
  });
});
