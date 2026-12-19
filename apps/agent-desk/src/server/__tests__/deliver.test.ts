import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import {
  schemaOfHealth,
  schemaOfSource,
  schemaRefusal,
  waitForSchema,
} from '@robota-sdk/service-kit/delivery';

import { checkFormerAddress } from '../../../scripts/former-address.mjs';
import { askGuide } from '../../../scripts/visitor-check.mjs';
import { SCHEMA_VERSION } from '../store';

describe('a delivery never takes a store back', () => {
  it('reads the commit’s schema from the store source without running it', () => {
    const source = readFileSync(new URL('../store.ts', import.meta.url), 'utf8');
    expect(schemaOfSource(source)).toBe(SCHEMA_VERSION);
    expect(() => schemaOfSource('const nothing = 1;')).toThrow(/SCHEMA_VERSION/u);
  });

  it('reads the live schema from the health answer, if it names one', () => {
    expect(schemaOfHealth({ ok: true, schema: 3 })).toBe(3);
    expect(schemaOfHealth({ ok: true })).toBeUndefined();
    expect(schemaOfHealth({ ok: true, schema: '3' })).toBeUndefined();
    expect(schemaOfHealth(undefined)).toBeUndefined();
  });

  it('refuses a commit older than the live store', () => {
    expect(schemaRefusal(4, 3)).toMatch(/schema 4.*writes 3/u);
  });

  it('goes on for the same or a newer commit, and when the live site names no schema', () => {
    expect(schemaRefusal(3, 3)).toBeUndefined();
    expect(schemaRefusal(3, 4)).toBeUndefined();
    expect(schemaRefusal(undefined, 1)).toBeUndefined();
  });
});

describe('what a delivery looks at on the live site', () => {
  const QUICK = { every: 1, within: 5_000 };
  const servers: Server[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
  });

  /** A site that gives these answers in turn, the last one again and again. */
  async function site(...answers: [number, unknown][]) {
    const asked: { method?: string; url?: string; body: string }[] = [];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += String(chunk)));
      request.on('end', () => {
        asked.push({ method: request.method, url: request.url, body });
        const [status, answer] = answers[Math.min(asked.length, answers.length) - 1] ?? [500, {}];
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(typeof answer === 'string' ? answer : JSON.stringify(answer));
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked };
  }
  const working = { id: 't1', status: 'working' };
  const done = { id: 't1', status: 'done', reply: 'Hello' };
  const unavailable = { error: { code: 'unavailable', message: 'unavailable' } };

  it('waits for the delivered version, while the old one still answers and the new one starts', async () => {
    const live = await site(
      [200, { ok: true, schema: 3 }],
      [500, 'error code: 1101'],
      [200, { ok: true, schema: 6 }],
    );
    await waitForSchema(live.url, 6, QUICK);
    expect(live.asked).toHaveLength(3);
  });

  it('gives up on a version that never answers, and says what does', async () => {
    const old = await site([200, { ok: true, schema: 3 }]);
    await expect(waitForSchema(old.url, 6, { every: 1, within: 20 })).rejects.toThrow(
      /schema 6.*"schema":3/u,
    );
  });

  it('asks on through an error of a moment, with the same question', async () => {
    const live = await site(
      [503, unavailable],
      [202, working],
      [503, unavailable],
      [500, 'error code: 1101'],
      [200, working],
      [200, done],
    );
    expect(await askGuide(live.url, 'e1', QUICK)).toBe('answered after 3 errors');
    const [first, second, ...reads] = live.asked;
    expect(first?.url).toBe('/api/public/e1/messages');
    expect(second?.body).toBe(first?.body);
    expect(reads.map((read) => read.url)).toEqual(Array(4).fill('/api/turns/t1?wait=20'));
  });

  it('takes a refusal for want of room as the service working', async () => {
    const full = await site([429, { error: { code: 'service_daily_limit' } }]);
    expect(await askGuide(full.url, 'e1', QUICK)).toBe('service_daily_limit');
    const during = await site(
      [202, working],
      [200, { ...working, status: 'failed', error: 'service_daily_limit' }],
    );
    expect(await askGuide(during.url, 'e1', QUICK)).toBe('service_daily_limit');
    const often = await site([429, { error: { code: 'rate_limited' } }]);
    expect(await askGuide(often.url, 'e1', QUICK)).toBe('rate_limited');
  });

  it('fails when nobody can be answered, and names the reason', async () => {
    const gone = await site([404, { error: { code: 'not_found' } }]);
    await expect(askGuide(gone.url, 'e1', QUICK)).rejects.toThrow(/refused: not_found/u);
    const failed = await site(
      [202, working],
      [200, { ...working, status: 'failed', error: 'unavailable' }],
    );
    await expect(askGuide(failed.url, 'e1', QUICK)).rejects.toThrow(/ended failed unavailable/u);
    const down = await site([202, working], [503, unavailable]);
    await expect(askGuide(down.url, 'e1', { every: 1, within: 20 })).rejects.toThrow(
      /in time, with \d+ errors: unavailable/u,
    );
  });

  it('does not take the limit it runs into by asking again for a service that works', async () => {
    const limited: [number, unknown] = [429, { error: { code: 'rate_limited' } }];
    const broken = await site([503, unavailable], limited);
    await expect(askGuide(broken.url, 'e1', { every: 1, within: 20 })).rejects.toThrow(
      /in time, with 1 errors: rate_limited/u,
    );
    const recovered = await site([503, unavailable], limited, [202, working], [200, done]);
    expect(await askGuide(recovered.url, 'e1', QUICK)).toBe('answered after 1 errors');
  });

  it('fails when the service has paused, because then nobody is answered', async () => {
    const during = await site(
      [202, working],
      [200, { ...working, status: 'failed', error: 'paused' }],
    );
    await expect(askGuide(during.url, 'e1', QUICK)).rejects.toThrow(/ended failed paused/u);
  });
});

describe('the hostname the service had before', () => {
  const HERE = 'https://front.example';
  const servers: Server[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
  });

  /** Whoever has the hostname, answering one thing after the other, the last one again and again. */
  async function holder(...answers: [status: number, location?: string][]) {
    const asked: (string | undefined)[] = [];
    const server = createServer((request, response) => {
      asked.push(request.url);
      const [status, location] = answers[Math.min(asked.length, answers.length) - 1] ?? [500];
      response.writeHead(status, location ? { location } : {}).end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked };
  }
  const check = (former: string) => checkFormerAddress(former, HERE, { every: 1 });

  it('may be given up once it leads the embed script here', async () => {
    const taken = await holder([301, `${HERE}/embed.js`]);
    await check(taken.url);
    expect(taken.asked).toEqual(['/embed.js']);
    const restarting = await holder([503], [301, `${HERE}/embed.js`]);
    await check(restarting.url);
  });

  it('is kept as long as nobody leads from there to here, and the reason is said', async () => {
    // The service itself still answers there, or somebody who knows nothing of what was given out.
    for (const answer of [[200], [404], [301, 'https://elsewhere.example/embed.js']] as const) {
      const { url } = await holder(answer as [number, string?]);
      await expect(check(url)).rejects.toThrow(/nobody would answer there.*assistant first/u);
    }
    const { url } = await holder([200]);
    await expect(check(url)).rejects.toThrow(`${url}/embed.js answers 200`);
    const gone = servers.pop();
    await new Promise((resolve) => gone?.close(resolve));
    await expect(check(url)).rejects.toThrow(`${url}/embed.js does not answer`);
  });
});
