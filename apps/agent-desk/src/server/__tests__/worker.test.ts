import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import { nodeSql } from '@robota-sdk/service-kit/testing/node';

import type { IEnv } from '../env';
import { createStore, remoteOf } from '../store';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));
const { default: worker } = await import('../worker');

const NEW = 'https://front.example';
const FORMER = 'https://former.example';
const SLUG = 'abcdefghjk';
const FILES: Record<string, string> = {
  '/embed.js': 'const origins=__ORIGINS__;',
  '/robots.txt': 'robots',
};

/** The Worker as it is served, over its own store, with the built files it was given. */
function service(vars: Partial<IEnv> = {}) {
  const store = remoteOf(createStore(nodeSql().sql)) as unknown as Record<
    string,
    (...args: unknown[]) => Promise<unknown>
  >;
  const mails: { from: unknown; subject: string }[] = [];
  const env = {
    ASSETS: {
      fetch: async (request: Request) => {
        if (request.headers.get('if-none-match') === '"v1"')
          return new Response(null, { status: 304, headers: { etag: '"v1"' } });
        const { pathname } = new URL(request.url);
        const body = FILES[pathname] ?? (pathname.endsWith('.html') ? pathname : undefined);
        const headers = { 'content-type': 'text/javascript', etag: '"v1"' };
        return body === undefined
          ? new Response('', { status: 404 })
          : new Response(body, { headers });
      },
    },
    DATA: {
      idFromName: () => 'id',
      get: () => ({ call: (name: string, args: unknown[]) => store[name]?.(...args) }),
    },
    EMAIL: { send: async (mail: (typeof mails)[number]) => void mails.push(mail) },
    PLATFORM_URL: 'https://platform.example',
    PLATFORM_KEY: 'key',
    SESSION_SECRET: 'a-test-secret-of-at-least-32-characters!!',
    PUBLIC_URL: NEW,
    FORMER_HOST: new URL(FORMER).hostname,
    MAIL_FROM: 'desk@mail.example',
    ...vars,
  } as unknown as IEnv;
  const context = { waitUntil: () => undefined } as unknown as ExecutionContext;
  const ask = (url: string, init?: RequestInit) =>
    worker.fetch(new Request(url, init) as Parameters<typeof worker.fetch>[0], env, context);
  return { ask, mails };
}

describe('the address the service had before', () => {
  it.each([
    '/',
    '/ko',
    '/app',
    '/app/agents/a1/messages?from=mail',
    '/terms?lang=ko',
    '/privacy',
    '/nowhere',
    `/a/${SLUG}`,
    `/a/${SLUG}?lang=ko`,
  ])('leads whoever opens %s to the same page at the new one, for now only', async (path) => {
    const { ask } = service();
    for (const method of ['GET', 'HEAD']) {
      const answer = await ask(FORMER + path, { method });
      expect(answer.status).toBe(302);
      expect(answer.headers.get('location')).toBe(NEW + path);
      // Another service takes the address over, so no browser may remember where it led.
      expect(answer.headers.get('cache-control')).toBe('no-store');
    }
    expect((await ask(NEW + path)).headers.get('location')).toBeNull();
  });

  it('still answers what websites and open pages ask for', async () => {
    const { ask } = service();
    // A website's policy may name the address its button came from, which a redirect would leave.
    const frame = await ask(`${FORMER}/a/${SLUG}?embed=1`);
    expect(frame.status).toBe(404);
    expect(await frame.text()).toBe('/chat.html');
    expect(frame.headers.get('content-security-policy')).toContain('frame-ancestors https:');
    expect((await ask(`${FORMER}/embed.js`)).status).toBe(200);
    expect(await (await ask(`${FORMER}/robots.txt`)).text()).toBe('robots');
    expect((await ask(`${FORMER}/api/health`)).status).toBe(200);
    expect(await (await ask(`${FORMER}/api/session`)).json()).toMatchObject({ user: null });
  });

  it('takes a write from its own open pages, and from no page of the new address', async () => {
    const { ask } = service();
    const post = (origin: string) =>
      ask(`${FORMER}/api/session/code`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ email: 'a@x.com', locale: 'en' }),
      });
    expect((await post(FORMER)).status).toBe(202);
    expect((await post(NEW)).status).toBe(403);
  });

  it('is nothing special where the configuration names none', async () => {
    const { ask } = service({ FORMER_HOST: undefined });
    expect((await ask(`${FORMER}/terms`)).status).toBe(200);
  });
});

describe('the embed script', () => {
  it.each([
    [NEW, [NEW]],
    // Once the former address leads to the new one, a frame asked for there speaks from the new one.
    [FORMER, [FORMER, NEW]],
  ])('is told at %s where it was answered, and where the service is', async (asked, origins) => {
    const { ask } = service();
    const answer = await ask(`${asked}/embed.js`);
    expect(await answer.text()).toBe(`const origins=${JSON.stringify(origins)};`);
    expect(answer.headers.get('content-type')).toContain('javascript');
  });

  it('is not sent again to a browser that has it', async () => {
    const { ask } = service();
    const answer = await ask(`${NEW}/embed.js`, { headers: { 'if-none-match': '"v1"' } });
    expect(answer.status).toBe(304);
    expect(answer.headers.get('etag')).toBe('"v1"');
  });
});

describe('the configuration', () => {
  it('serves each environment at its own address, and production also at the one it had', () => {
    const jsonc = readFileSync(new URL('../../../wrangler.jsonc', import.meta.url), 'utf8');
    const production = JSON.parse(
      jsonc.replace(/^\s*\/\/.*$/gmu, '').replace(/,(?=\s*[}\]])/gu, ''),
    );
    const hosts = ({ routes }: { routes: { pattern: string; custom_domain: boolean }[] }) =>
      routes.map(({ pattern, custom_domain: own }) => own && pattern);
    const { staging } = production.env;
    expect(production.vars.PUBLIC_URL).toBe('https://frontdesk.robota.io');
    expect(hosts(production)).toEqual(['frontdesk.robota.io', production.vars.FORMER_HOST]);
    expect(staging.vars.FORMER_HOST).toBeUndefined();
    expect(hosts(staging)).toEqual([new URL(staging.vars.PUBLIC_URL).hostname]);
  });
});

describe('mail', () => {
  it.each(['en', 'ko'])('names the service as its sender, in %s', async (locale) => {
    const { ask, mails } = service();
    await ask(`${NEW}/api/session/code`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: NEW },
      body: JSON.stringify({ email: 'a@x.com', locale }),
    });
    expect(mails).toHaveLength(1);
    expect(mails[0]?.from).toEqual({ email: 'desk@mail.example', name: 'Robota Front Desk' });
    expect(mails[0]?.subject).toContain('Robota Front Desk');
  });
});
