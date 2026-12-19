import { describe, expect, it } from 'vitest';

import {
  builtPage,
  contentPolicy,
  languageOf,
  pageHeaders,
  preferredLocale,
  staticPageAt,
} from '../../index.js';

const locales = ['ko', 'en'] as const;

describe('the language of a browser', () => {
  it.each([
    ['ko-KR,ko;q=0.9,en-US;q=0.8', 'ko'],
    ['en-US,en;q=0.9,ko;q=0.8', 'en'],
    ['fr-FR,fr;q=0.9,ko;q=0.5,en;q=0.4', 'ko'],
    ['en;q=0.5, KO;q=0.6', 'ko'],
    ['ko;q=0, en;q=0.1', 'en'],
    ['kok-IN', 'en'],
    ['fr-FR,fr;q=0.9', 'en'],
    ['ko;q=0', 'en'],
    ['ko;q=x', 'en'],
    ['*', 'ko'],
    ['', 'ko'],
    [null, 'ko'],
  ])('is read from %j', (header, locale) => {
    expect(preferredLocale(header, { locales, other: 'en', none: 'ko' })).toBe(locale);
  });

  it('falls back to one language alone where that is all a service names', () => {
    for (const header of ['fr', '*', '', null])
      expect(preferredLocale(header, { locales, other: 'en' })).toBe('en');
  });

  it('gives way to the one the address asks for, and the answer says which it was', () => {
    const request = new Request('https://a.test/', { headers: { 'accept-language': 'ko' } });
    const choice = { locales, other: 'en' } as const;
    expect(languageOf(request, 'en', choice)).toEqual({
      locale: 'en',
      headers: { 'content-language': 'en' },
    });
    expect(languageOf(request, undefined, choice)).toEqual({
      locale: 'ko',
      headers: { 'content-language': 'ko', vary: 'accept-language' },
    });
  });
});

describe('the address of a page', () => {
  const pages = ['landing', 'terms'] as const;
  const at = (path: string) => staticPageAt(new URL(`https://a.test${path}`), { pages, locales });

  it.each([
    ['/', { path: '/', page: 'landing' }],
    ['/ko', { path: '/ko', page: 'landing', locale: 'ko' }],
    ['/en/', { path: '/en', page: 'landing', locale: 'en' }],
    ['/ko?lang=en', { path: '/ko', page: 'landing', locale: 'en' }],
    ['/terms/?lang=ko', { path: '/terms', page: 'terms', locale: 'ko' }],
    ['/terms?lang=xx', { path: '/terms', page: 'terms' }],
    ['/landing', { path: '/landing' }],
    ['/ko/app', { path: '/ko/app' }],
    ['/privacy?lang=ko', { path: '/privacy', locale: 'ko' }],
  ])('%s', (path, expected) => {
    expect(at(path)).toEqual(expected);
  });
});

describe('a built page', () => {
  const url = new URL('https://a.test/ko');
  const assets = {
    fetch: (request: Request) =>
      Promise.resolve(
        request.url === 'https://a.test/landing-ko.html'
          ? new Response('<head></head>', { headers: { etag: 'x', 'cache-control': 'max-age=9' } })
          : new Response('', { status: 404 }),
      ),
  };
  const headers = () =>
    pageHeaders({ 'content-security-policy': contentPolicy(), 'referrer-policy': 'no-referrer' });

  it('carries the headers of the service and none of the file', async () => {
    const page = await builtPage(assets, url, {
      file: 'landing-ko.html',
      headers: headers(),
      status: 404,
      fill: (html) => html.replace('</head>', 'x</head>'),
    });
    expect(page?.status).toBe(404);
    expect(await page?.text()).toBe('<head>x</head>');
    expect([...(page?.headers.keys() ?? [])]).toEqual([
      'cache-control',
      'content-security-policy',
      'content-type',
      'referrer-policy',
      'x-content-type-options',
    ]);
    expect(page?.headers.get('cache-control')).toBe('no-cache');
  });

  it('is nothing when the build made no such file', async () => {
    expect(
      await builtPage(assets, url, { file: 'other.html', headers: headers() }),
    ).toBeUndefined();
  });

  it('loads its own files only, works beside a worker or in a frame only where that is said', () => {
    expect(contentPolicy()).not.toMatch(/unsafe|https?:|\*|worker/u);
    expect(contentPolicy({ workers: true })).toContain("worker-src 'self'; base-uri 'none'");
    expect(contentPolicy({ framedBy: 'https:' })).toMatch(/frame-ancestors https:$/u);
  });
});
