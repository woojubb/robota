import { afterEach, describe, expect, it, vi } from 'vitest';

import { ask, call } from '../client';

describe('a request of the page', () => {
  afterEach(() => void vi.unstubAllGlobals());
  const sent = () => {
    const fetch = vi.fn(async (_path: string, _init: RequestInit) => Response.json({}));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  };

  it('always carries an object when it changes something, because browsers send an empty body else', async () => {
    const fetch = sent();
    await call('POST /turns/:id/stop', { params: ['t 1'] });
    await ask('DELETE', '/session');
    expect(fetch.mock.calls.map(([path, { body }]) => [path, body])).toEqual([
      ['/api/me/turns/t%201/stop', '{}'],
      ['/api/session', '{}'],
    ]);
  });

  it('carries nothing when it reads', async () => {
    const fetch = sent();
    await call('GET /agenda');
    expect(fetch.mock.calls[0]?.[1]).toEqual({ method: 'GET' });
  });
});
