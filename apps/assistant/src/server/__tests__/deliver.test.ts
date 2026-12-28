import { readFileSync } from 'node:fs';

import { schemaOfSource } from '@robota-sdk/service-kit/delivery';
import { afterEach, expect, it, vi } from 'vitest';

// Plain JavaScript, as the delivery runs it.
import { isAssistant, waitForApp } from '../../../scripts/live-check.mjs';
import { SCHEMA_VERSION } from '../schema-version';

it('a delivery reads the commit’s schema from its source without running it', () => {
  const source = readFileSync(new URL('../schema-version.ts', import.meta.url), 'utf8');
  expect(schemaOfSource(source)).toBe(SCHEMA_VERSION);
});

it('a delivery takes only an answer that counts who is late for the assistant’s', () => {
  expect(isAssistant({ ok: true, schema: 8, late: 0 })).toBe(true);
  expect(isAssistant({ ok: true, schema: 8, late: 2 })).toBe(true);
  // The visitor service, which had the hostname before, with a store of its own.
  expect(isAssistant({ ok: true, schema: 99 })).toBe(false);
  expect(isAssistant({})).toBe(false);
});

const site = 'https://desk.example.org';
const page = [
  '<script type="module" crossorigin src="/assets/index-one.js"></script>',
  '<link rel="modulepreload" crossorigin href="/assets/session-two.js">',
  '<link rel="stylesheet" crossorigin href="/assets/index-three.css">',
].join('\n');

function build(html = page) {
  return (name: string) => Buffer.from(name === 'index.html' ? html : name);
}

afterEach(() => vi.unstubAllGlobals());

it('waits for this app and checks its scripts and styles without any signed-in request', async () => {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe('error');
    expect(new Headers(init.headers).has('authorization')).toBe(false);
    expect(new Headers(init.headers).has('cookie')).toBe(false);
    asked.push(url);
    if (url === site + '/app') return new Response(asked.length === 1 ? 'old page' : page);
    return new Response(url.slice(site.length + 1));
  });
  await waitForApp(site, { read: build(), attempts: 2, every: 0 });
  expect(asked).toEqual(
    ['/app', '/app', '/assets/index-one.js', '/assets/session-two.js', '/assets/index-three.css'].map(
      (path) => site + path,
    ),
  );
});

it.each([
  ['/app', 200],
  ['/assets/index-one.js', 200],
  ['/assets/session-two.js', 200],
  ['/assets/index-three.css', 404],
] as const)('refuses a stale or unavailable %s', async (path, status) => {
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === site + path) return new Response('private error text', { status });
    return new Response(url === site + '/app' ? page : url.slice(site.length + 1));
  });
  await expect(waitForApp(site, { read: build(), attempts: 1 })).rejects.toThrow(
    new Error('Desk delivery could not verify ' + path),
  );
});

it('refuses an asset path outside the local build before fetching anything', async () => {
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  const unsafe = page.replace('/assets/session-two.js', '/assets/../session-two.js');
  await expect(waitForApp(site, { read: build(unsafe) })).rejects.toThrow(/build/);
  expect(request).not.toHaveBeenCalled();
});
