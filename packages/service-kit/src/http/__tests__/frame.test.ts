import { describe, expect, it } from 'vitest';

import { createHttpFrame, json, type TRoute } from '../frame.js';

const SITE = 'https://one.example';

class Closed extends Error {}

/** A service with a code of its own, `too_early`, and an error that has its own answer. */
function service(routes: (frame: ReturnType<typeof frameOf>['frame']) => TRoute[]) {
  const { frame, logs } = frameOf();
  return { api: frame.serve(routes(frame)), logs };
}
function frameOf() {
  const logs: { event: string; detail: Record<string, unknown> }[] = [];
  const frame = createHttpFrame<'too_early'>({
    status: {
      invalid: 400,
      forbidden: 403,
      not_found: 404,
      rate_limited: 429,
      unavailable: 503,
      too_early: 425,
    },
    maxBodyBytes: 40,
    log: (event, detail) => logs.push({ event, detail }),
    codeOf: (error) => (error instanceof Closed ? 'too_early' : undefined),
  });
  return { frame, logs };
}

const send = (path: string, init: RequestInit = {}) => new Request(`${SITE}${path}`, init);
const SAME = { 'sec-fetch-site': 'same-origin' };
const JSON_TYPE = { 'content-type': 'application/json' };

describe('who may write', () => {
  const { api } = service(() => [
    ['POST', /^\/write$/u, async () => json({ written: true })],
    ['POST', /^\/operator$/u, async () => json({ written: true }), { bearer: true }],
    ['GET', /^\/read$/u, async () => json({ read: true })],
  ]);
  const status = async (request: Request) => (await api(request)).status;

  it('is a page of the service, told by the browser', async () => {
    expect(await status(send('/write', { method: 'POST', headers: SAME }))).toBe(200);
    expect(await status(send('/write', { method: 'POST', headers: { origin: SITE } }))).toBe(200);
  });

  it('is no other site, and nobody who does not say where they come from', async () => {
    const strangers: Record<string, string>[] = [
      {},
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site', origin: SITE },
      { origin: 'https://other.example' },
    ];
    for (const headers of strangers)
      expect(
        await status(send('/write', { method: 'POST', headers })),
        JSON.stringify(headers),
      ).toBe(403);
    const insecure = new Request('http://one.example/write', { method: 'POST', headers: SAME });
    expect(await status(insecure)).toBe(403);
  });

  it('is whoever holds the bearer token where the route checks one, and a read is open', async () => {
    expect(await status(send('/operator', { method: 'POST' }))).toBe(200);
    expect(await status(send('/read', { headers: { 'sec-fetch-site': 'cross-site' } }))).toBe(200);
  });
});

describe('a route whose path holds the token', () => {
  it('takes the form a mail company’s servers post, and never sees what is in it', async () => {
    let seen: { body: unknown; text: string; token?: string } | undefined;
    const { api } = service(() => [
      [
        'POST',
        /^\/stop\/([^/]+)$/u,
        async ({ request, params }) => {
          seen = { body: request.body, text: await request.text(), token: params[0] };
          return json({});
        },
        { pathToken: true },
      ],
    ]);
    const answer = await api(
      send('/stop/abc', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'List-Unsubscribe=One-Click',
      }),
    );
    expect(answer.status).toBe(200);
    expect(seen).toEqual({ body: null, text: '', token: 'abc' });
  });
});

describe('what a request ends with', () => {
  it('is the code of the service with its status, and no other word', async () => {
    const { api } = service(({ refuse }) => [['GET', /^\/x$/u, async () => refuse('too_early')]]);
    const answer = await api(send('/x'));
    expect(answer.status).toBe(425);
    expect(await answer.json()).toEqual({ error: { code: 'too_early', message: 'too early' } });
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect((await api(send('/elsewhere'))).status).toBe(404);
    expect((await api(send('/x', { method: 'DELETE', headers: SAME }))).status).toBe(404);
  });

  it('is `unavailable` for an error nobody expected, logged by its kind only', async () => {
    const { api, logs } = service(() => [
      ['GET', /^\/known$/u, () => Promise.reject(new Closed('secret words'))],
      [
        'GET',
        /^\/unknown$/u,
        () => Promise.reject(Object.assign(new TypeError('secret words'), { code: 'E_DOWN' })),
      ],
    ]);
    expect((await api(send('/known'))).status).toBe(425);
    expect(logs).toEqual([]);
    const answer = await api(send('/unknown'));
    expect(answer.status).toBe(503);
    expect(await answer.text()).not.toContain('secret');
    expect(logs).toEqual([
      { event: 'unexpected error', detail: { kind: 'E_DOWN', name: 'TypeError' } },
    ]);
  });

  it('is a refusal when the limiter says so', async () => {
    const { api } = service(({ limited }) => [
      [
        'GET',
        /^\/(.*)$/u,
        async ({ params }) => {
          await limited(undefined, 'anyone');
          await limited({ limit: async ({ key }) => ({ success: key !== 'many' }) }, params[0]!);
          return json({});
        },
      ],
    ]);
    expect((await api(send('/few'))).status).toBe(200);
    expect((await api(send('/many'))).status).toBe(429);
  });
});

describe('what reaches a handler', () => {
  const { api } = service(({ readBody }) => [
    ['POST', /^\/echo$/u, async ({ request }) => json(await readBody(request))],
    ['GET', /^\/of\/([^/]+)$/u, async ({ params }) => json(params)],
  ]);
  const post = (body: string, headers: Record<string, string> = JSON_TYPE) =>
    api(send('/echo', { method: 'POST', headers: { ...SAME, ...headers }, body }));

  it('is one JSON object within the size the service set', async () => {
    expect(await (await post('{"a":1}')).json()).toEqual({ a: 1 });
    expect(await (await post('')).json()).toEqual({});
    for (const body of ['[1]', 'null', '"a"', '{', `{"a":"${'x'.repeat(40)}"}`])
      expect((await post(body)).status, body).toBe(400);
    expect((await post('{}', { 'content-type': 'text/plain' })).status).toBe(400);
  });

  it('is the decoded part of the path, or nothing where it cannot be decoded', async () => {
    expect(await (await api(send('/of/a%20b'))).json()).toEqual(['a b']);
    expect(await (await api(send('/of/%E0%A4%A'))).json()).toEqual(['']);
  });
});
