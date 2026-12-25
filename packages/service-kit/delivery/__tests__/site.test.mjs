import { createServer } from 'node:http';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  askSite,
  fetchSite,
  schemaOfHealth,
  schemaOfSource,
  schemaRefusal,
  waitForSchema,
} from '../index.mjs';

const servers = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/** A site that gives these answers in turn, the last one again and again. */
async function site(...answers) {
  const asked = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += String(chunk)));
    request.on('end', () => {
      asked.push({ method: request.method, url: request.url, body, headers: request.headers });
      const [status, answer, headers = {}] = answers[Math.min(asked.length, answers.length) - 1];
      response.writeHead(status, { 'content-type': 'application/json', ...headers });
      response.end(typeof answer === 'string' ? answer : JSON.stringify(answer));
    });
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { port, url: `http://127.0.0.1:${port}`, asked };
}
const here = (_host, options, done) =>
  options.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4);

describe('a delivery never takes a store back', () => {
  it('reads the live schema from the health answer, if it names one', () => {
    expect(schemaOfHealth({ ok: true, schema: 3 })).toBe(3);
    for (const body of [{ ok: true }, { ok: true, schema: '3' }, undefined])
      expect(schemaOfHealth(body)).toBeUndefined();
    expect(() => schemaOfSource('const nothing = 1;')).toThrow(/SCHEMA_VERSION/u);
  });

  it('refuses a commit older than the live store, and no other', () => {
    expect(schemaRefusal(4, 3)).toMatch(/schema 4.*writes 3/u);
    for (const [live, commit] of [
      [3, 3],
      [3, 4],
      [undefined, 1],
    ])
      expect(schemaRefusal(live, commit)).toBeUndefined();
  });
});

describe('waiting for the delivered version', () => {
  it('goes on while the old one still answers and the new one starts', async () => {
    const live = await site(
      [200, { ok: true, schema: 3 }],
      [500, 'error code: 1101'],
      [200, { ok: true, schema: 6 }],
    );
    await waitForSchema(live.url, 6, { every: 1, within: 5_000 });
    expect(live.asked).toHaveLength(3);
  });

  it('gives up on a version that never answers, and says what does', async () => {
    const old = await site([200, { ok: true, schema: 3 }]);
    await expect(waitForSchema(old.url, 6, { every: 1, within: 20 })).rejects.toThrow(
      /schema 6.*"schema":3/u,
    );
  });
});

describe('a name this computer still takes for unknown', () => {
  // Unknown here by the test's word, not by what this machine's resolver makes of the name.
  beforeEach(() => {
    const real = fetch;
    vi.stubGlobal('fetch', async (url, init) => {
      if (!new URL(url).hostname.endsWith('.invalid')) return real(url, init);
      throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is asked for where it was made, so a site that is up is found', async () => {
    const live = await site([200, { ok: true, schema: 6 }]);
    const name = `http://made-just-now.invalid:${live.port}`;
    await waitForSchema(name, 6, { every: 1, within: 5_000, lookup: here });
    expect(live.asked).toHaveLength(1);
  });

  it('is asked the same question there, and answers with all it says', async () => {
    const live = await site([
      201,
      { id: 't1' },
      { 'set-cookie': ['a=1; Path=/', 'b=2; Path=/'], location: '/next' },
    ]);
    const answer = await fetchSite(
      `http://made-just-now.invalid:${live.port}/api/x?y=1`,
      { method: 'POST', headers: { authorization: 'Bearer t' }, body: '{"text":"hello"}' },
      here,
    );
    expect(live.asked[0]).toMatchObject({
      method: 'POST',
      url: '/api/x?y=1',
      body: '{"text":"hello"}',
      headers: { authorization: 'Bearer t' },
    });
    expect(answer.status).toBe(201);
    expect(answer.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/']);
    expect(await answer.json()).toEqual({ id: 't1' });
  });

  it('is no answer when nobody knows it there either, or it says nothing', async () => {
    const nobody = (_host, _options, done) => done(new Error('unknown'));
    expect(await askSite('http://nowhere.invalid', '/api/health', undefined, nobody)).toEqual({
      status: 503,
      body: {},
    });
    const gone = await site([200, {}]);
    servers.pop().close();
    // Known, and nobody there: the other way would find nobody either.
    let asked = false;
    await expect(fetchSite(gone.url, {}, () => (asked = true))).rejects.toThrow();
    expect(asked).toBe(false);
  });
});
