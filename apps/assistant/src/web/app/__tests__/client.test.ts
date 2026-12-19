import { afterEach, describe, expect, it, vi } from 'vitest';

import { PERSON_HEADER } from '../../../shared/contract';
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
