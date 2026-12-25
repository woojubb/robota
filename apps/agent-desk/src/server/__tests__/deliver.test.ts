import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { schemaOfSource } from '@robota-sdk/service-kit/delivery';

import { checkFormerAddress } from '../../../scripts/former-address.mjs';
import { askGuide, checkLive } from '../../../scripts/visitor-check.mjs';
import { SCHEMA_VERSION } from '../store';

it('a delivery reads the commit’s schema from the store source without running it', () => {
  const source = readFileSync(new URL('../store.ts', import.meta.url), 'utf8');
  expect(schemaOfSource(source)).toBe(SCHEMA_VERSION);
});

describe('what a delivery looks at on the live site', () => {
  const QUICK = { every: 1, within: 5_000 };
  const servers: Server[] = [];
  afterEach(() => {
    vi.restoreAllMocks();
    for (const server of servers.splice(0)) server.close();
  });

  /** The time of a check runs out once the site has given this many answers, however long each one took. */
  function outOfTimeAfter(answers: number, asked: readonly unknown[]) {
    const started = Date.now();
    return vi
      .spyOn(Date, 'now')
      .mockImplementation(() => started + (asked.length < answers ? 0 : QUICK.within));
  }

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

  it('asks the guide agent the page names, the English one first, and says what was seen', async () => {
    const page = (guides: string) =>
      [200, `<head><meta name="desk-guide" content="${guides}"></head>`] as [number, unknown];
    const live = await site(page('ko:k1 en:e1'), [202, working], [200, done]);
    expect(await checkLive(live.url, QUICK)).toBe(
      'a visitor turn with the guide agent was answered',
    );
    expect(live.asked.map(({ url }) => url)).toEqual([
      '/',
      '/api/public/e1/messages',
      '/api/turns/t1?wait=20',
    ]);
    const full = await site(page('ko:k1'), [429, { error: { code: 'service_daily_limit' } }]);
    expect(await checkLive(full.url, QUICK)).toMatch(/no turn could run \(service_daily_limit\)/u);
    const none = await site([200, '<head></head>']);
    expect(await checkLive(none.url, QUICK)).toMatch(/no guide agent/u);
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
    outOfTimeAfter(3, down.asked);
    await expect(askGuide(down.url, 'e1', QUICK)).rejects.toThrow(
      /in time, with 2 errors: unavailable/u,
    );
  });

  it('does not take the limit it runs into by asking again for a service that works', async () => {
    const limited: [number, unknown] = [429, { error: { code: 'rate_limited' } }];
    const broken = await site([503, unavailable], limited);
    const clock = outOfTimeAfter(2, broken.asked);
    await expect(askGuide(broken.url, 'e1', QUICK)).rejects.toThrow(
      /in time, with 1 errors: rate_limited/u,
    );
    clock.mockRestore();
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
