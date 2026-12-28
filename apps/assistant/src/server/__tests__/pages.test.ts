import { describe, expect, it } from 'vitest';

import type { IEnv } from '../env';
import { servePage } from '../pages';

/** The built files, each answering with its own name. */
const files = [
  'index.html',
  ...['landing', 'terms', 'privacy', 'missing'].flatMap((page) =>
    ['ko', 'en'].map((locale) => `${page}-${locale}.html`),
  ),
];
const assets = (there: readonly string[]) =>
  ({
    fetch: (request: Request) => {
      const name = new URL(request.url).pathname.slice(1);
      return Promise.resolve(
        there.includes(name)
          ? new Response(name, { headers: { 'cache-control': 'public, max-age=9' } })
          : new Response('', { status: 404 }),
      );
    },
  }) as unknown as IEnv['ASSETS'];

async function open(path: string, language?: string | null, method = 'GET', there = files) {
  const request = new Request(`https://assistant.test${path}`, {
    method,
    headers: language ? { 'accept-language': language } : {},
  });
  return servePage(request, { ASSETS: assets(there) }, new URL(request.url));
}
const fileOf = async (path: string, language?: string | null) =>
  (await open(path, language)).text();

describe('the pages outside', () => {
  it.each([
    ['ko-KR,ko;q=0.9,en-US;q=0.8', 'ko'],
    ['en-US,en;q=0.9,ko;q=0.8', 'en'],
    ['fr-FR,fr;q=0.9,ko;q=0.5,en;q=0.4', 'ko'],
    ['en;q=0.5, KO;q=0.6', 'ko'],
    ['ko;q=0, en;q=0.1', 'en'],
    ['fr-FR,fr;q=0.9', 'en'],
    ['ko;q=0', 'en'],
    ['*', 'ko'],
    ['', 'ko'],
    [null, 'ko'],
  ])('reads the language from %j', async (header, locale) => {
    expect(await fileOf('/', header)).toBe(`landing-${locale}.html`);
  });

  it.each([
    ['/ko', 'landing-ko.html'],
    ['/en/', 'landing-en.html'],
    ['/?lang=ko', 'landing-ko.html'],
    ['/terms', 'terms-en.html'],
    ['/terms?lang=ko', 'terms-ko.html'],
    ['/privacy/?lang=ko', 'privacy-ko.html'],
    ['/privacy?lang=xx', 'privacy-en.html'],
  ])('follows the language of the address %s', async (path, file) => {
    expect(await fileOf(path, 'en')).toBe(file);
  });

  it('names its language, and that it was the browser that chose', async () => {
    const guessed = await open('/', 'ko');
    expect(guessed.headers.get('content-language')).toBe('ko');
    expect(guessed.headers.get('vary')).toBe('accept-language');
    expect((await open('/en', 'ko')).headers.get('vary')).toBeNull();
  });
});

describe('the application and unknown addresses', () => {
  it.each(['/app', '/app/', '/app/memory?at=3'])('gives the application at %s', async (path) => {
    const page = await open(path);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe('index.html');
  });

  it.each(['/application', '/ko/app', '/landing', '/missing', '/index.html', '/landing-ko.html'])(
    'has no page at %s and says so in the language of the reader',
    async (path) => {
      const page = await open(path, 'ko');
      expect(page.status).toBe(404);
      expect(await page.text()).toBe('missing-ko.html');
      expect(await fileOf(path, 'en')).toBe('missing-en.html');
    },
  );

  it('only reads', async () => {
    const answer = await open('/', 'ko', 'POST');
    expect(answer.status).toBe(405);
    expect(answer.headers.get('allow')).toBe('GET, HEAD');
    expect(await (await open('/', 'ko', 'HEAD')).text()).toBe('');
  });

  it('says that it is away when a file of the build is not there', async () => {
    const answer = await open('/', 'ko', 'GET', []);
    expect(answer.status).toBe(503);
    expect(answer.headers.get('cache-control')).toBe('no-store');
  });
});

describe('the headers of every page', () => {
  it.each(['/', '/app', '/nowhere'])('restrict %s to local files and only the app to the remote viewer', async (path) => {
    const { headers } = await open(path);
    const policy = headers.get('content-security-policy') ?? '';
    const viewer = 'frame-src https://live.browser.run';
    expect(policy.split('; ').filter((rule) => rule.startsWith('frame-src'))).toEqual(
      path === '/app' ? [viewer] : [],
    );
    expect(policy.replace(viewer, '')).not.toMatch(/unsafe|https?:|\*/u);
    for (const rule of [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "connect-src 'self'",
      "worker-src 'self'",
      "frame-ancestors 'none'",
    ])
      expect(policy.split('; ')).toContain(rule);
    expect(headers.get('referrer-policy')).toBe('no-referrer');
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(headers.get('cache-control')).toBe('no-cache');
  });
});

it('publishes a public OAuth client only on the configured origin', async () => {
  const env = { ASSETS: assets(files), PUBLIC_URL: 'https://assistant.test' };
  const openClient = (origin: string) => {
    const url = new URL('/oauth-client.json', origin);
    return servePage(new Request(url), env, url);
  };
  const response = await openClient(env.PUBLIC_URL);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    client_id: 'https://assistant.test/oauth-client.json', client_name: 'Robota Desk',
    redirect_uris: ['https://assistant.test/app/settings'],
    token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
  });
  expect((await openClient('https://preview.example')).status).toBe(404);
});
