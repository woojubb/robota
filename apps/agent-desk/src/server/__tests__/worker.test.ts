import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import { nodeSql } from '@robota-sdk/service-kit/testing/node';

import type { IEnv } from '../env';
import { createStore, remoteOf } from '../store';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));
const { default: worker } = await import('../worker');

const NEW = 'https://front.example';
const FILES: Record<string, string> = {
  '/embed.js': 'const origin=__ORIGIN__;',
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
    MAIL_FROM: 'desk@mail.example',
    ...vars,
  } as unknown as IEnv;
  const context = { waitUntil: () => undefined } as unknown as ExecutionContext;
  const ask = (url: string, init?: RequestInit) =>
    worker.fetch(new Request(url, init) as Parameters<typeof worker.fetch>[0], env, context);
  return { ask, mails };
}

describe('the embed script', () => {
  it('is told the address that answered it, which a redirect on the way hides from it', async () => {
    const { ask } = service();
    for (const origin of [NEW, 'https://staging.example']) {
      const answer = await ask(`${origin}/embed.js`);
      expect(await answer.text()).toBe(`const origin=${JSON.stringify(origin)};`);
      expect(answer.headers.get('content-type')).toContain('javascript');
    }
  });

  it('is not sent again to a browser that has it', async () => {
    const { ask } = service();
    const answer = await ask(`${NEW}/embed.js`, { headers: { 'if-none-match': '"v1"' } });
    expect(answer.status).toBe(304);
    expect(answer.headers.get('etag')).toBe('"v1"');
  });
});

describe('the configuration', () => {
  it('serves each environment at its own address alone', () => {
    const jsonc = readFileSync(new URL('../../../wrangler.jsonc', import.meta.url), 'utf8');
    const production = JSON.parse(
      jsonc.replace(/^\s*\/\/.*$/gmu, '').replace(/,(?=\s*[}\]])/gu, ''),
    );
    const hosts = ({ routes }: { routes: { pattern: string; custom_domain: boolean }[] }) =>
      routes.map(({ pattern, custom_domain: own }) => own && pattern);
    const { staging } = production.env;
    expect(production.vars.PUBLIC_URL).toBe('https://frontdesk.robota.io');
    for (const environment of [production, staging])
      expect(hosts(environment)).toEqual([new URL(environment.vars.PUBLIC_URL).hostname]);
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
