import { afterEach, describe, expect, it, vi } from 'vitest';

import { ask, CallError, failureOf } from '../request.js';

const answer = (status: number, body: string) =>
  vi.stubGlobal('fetch', async () => new Response(body, { status }));
const refusal = (code: string) => JSON.stringify({ error: { code, message: '' } });

describe('a request of a page', () => {
  afterEach(() => void vi.unstubAllGlobals());

  // Only then may the same request be repeated: otherwise the server said what became of it.
  it.each([
    [503, refusal('unavailable'), 'unavailable', true],
    [502, '<html>Bad gateway</html>', 'unavailable', true],
    [200, '{"id":"cut of', 'offline', true],
    [429, refusal('busy'), 'busy', false],
    [400, refusal('invalid'), 'invalid', false],
    [404, 'null', 'unavailable', false],
  ])('tells whether an answer was lost: %i %s', async (status, body, code, lost) => {
    answer(status, body);
    const error: unknown = await ask('POST', '/x').catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(CallError);
    expect(error).toMatchObject({ code, lost });
    expect(failureOf(error)).toBe(code);
  });

  it('counts no answer at all as lost, and anything else that goes wrong as no fault of the network', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('network')));
    await expect(ask('POST', '/x')).rejects.toMatchObject({ code: 'offline', lost: true });
    expect(failureOf(new Error('a bug'))).toBe('unavailable');
  });

  it('ends as the page ended it, and not as a failure', async () => {
    const given = new AbortController();
    vi.stubGlobal('fetch', (_: string, { signal }: RequestInit) => {
      given.abort(new Error('left'));
      return Promise.reject(signal?.reason as Error);
    });
    await expect(ask('GET', '/x', { signal: given.signal })).rejects.toThrow('left');
  });

  it('always carries an object when it changes something, because browsers send an empty body else', async () => {
    const fetch = vi.fn(async (_path: string, _init: RequestInit) => Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetch);
    await ask('GET', '/a', { headers: { 'x-who': 'p1' } });
    await ask('DELETE', '/a');
    await ask('POST', '/a', { body: { n: 1 }, keepalive: true });
    const sent = fetch.mock.calls.map(([path, { method, body, headers, keepalive }]) => [
      `${method} ${path}`,
      body,
      Object.fromEntries(new Headers(headers)),
      keepalive ?? false,
    ]);
    const json = { 'content-type': 'application/json' };
    expect(sent).toEqual([
      ['GET /api/a', undefined, { 'x-who': 'p1' }, false],
      ['DELETE /api/a', '{}', json, false],
      ['POST /api/a', '{"n":1}', json, true],
    ]);
  });
});
