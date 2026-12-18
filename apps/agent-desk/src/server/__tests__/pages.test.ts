import { describe, expect, it } from 'vitest';

import {
  AGENT_HEAD_MARKER,
  GUIDE_MARKER,
  contentSecurityPolicy,
  injectGuide,
  injectHead,
  pageHeaders,
  parseGuides,
  preferredLocale,
  routePage,
  servePage,
} from '../pages';

const route = (path: string) => routePage(new URL(`https://desk.test${path}`));

describe('routePage', () => {
  it.each([
    ['/', { page: 'landing' }],
    ['/ko', { page: 'landing', locale: 'ko' }],
    ['/en/', { page: 'landing', locale: 'en' }],
    ['/?lang=ko', { page: 'landing', locale: 'ko' }],
    ['/ko?lang=en', { page: 'landing', locale: 'en' }],
    ['/terms', { page: 'terms' }],
    ['/privacy?lang=ko', { page: 'privacy', locale: 'ko' }],
    ['/terms?lang=xx', { page: 'terms' }],
  ])('serves %s as a page complete in itself', (path, expected) => {
    expect(route(path)).toEqual({ kind: 'static', ...expected });
  });

  it.each(['/app', '/app/', '/app/agents/x'])('leaves %s to the script', (path) => {
    expect(route(path)).toEqual({ kind: 'app' });
  });

  it.each(['/application', '/a/x/y', '/landing', '/ko/app', '/index.html', '/landing-ko.html'])(
    'has no page at %s',
    (path) => {
      expect(route(path)).toEqual({ kind: 'missing' });
    },
  );

  it('knows an agent page and its embed form', () => {
    expect(route('/a/abcdefghjk')).toEqual({ kind: 'agent', slug: 'abcdefghjk', embed: false });
    expect(route('/a/abcdefghjk?embed=1')).toEqual({
      kind: 'agent',
      slug: 'abcdefghjk',
      embed: true,
    });
  });

  it.each(['/embed.js', '/api/health', '/api', '/assets/x.js', '/sitemap.xml', '/og-en.png'])(
    'leaves %s alone',
    (path) => {
      expect(route(path)).toBeUndefined();
    },
  );
});

describe('preferredLocale', () => {
  it.each([
    ['ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7', 'ko'],
    ['en-US,en;q=0.9,ko;q=0.8', 'en'],
    ['fr-FR,fr;q=0.9,ko;q=0.5,en;q=0.4', 'ko'],
    ['en;q=0.5, ko;q=0.6', 'ko'],
    ['en;q=0.3, ko;q=0', 'en'],
    ['ko;q=0', 'en'],
    ['kok-IN', 'en'],
    ['fr, *;q=0.1', 'en'],
    ['', 'en'],
    [null, 'en'],
  ])('reads %s as %s', (header, expected) => {
    expect(preferredLocale(header)).toBe(expected);
  });
});

describe('headers', () => {
  it('forbids inline script and other origins, and framing', () => {
    const csp = contentSecurityPolicy(false);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("img-src 'self' data:");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('unsafe');
  });

  it('lets any https site frame only the embedded chat', () => {
    expect(pageHeaders({ kind: 'app' }).get('content-security-policy')).toContain(
      "frame-ancestors 'none'",
    );
    expect(
      pageHeaders({ kind: 'agent', slug: 'x', embed: false }).get('content-security-policy'),
    ).toContain("frame-ancestors 'none'");
    const embed = pageHeaders({ kind: 'agent', slug: 'x', embed: true });
    expect(embed.get('content-security-policy')).toContain('frame-ancestors https:');
    expect(embed.get('x-frame-options')).toBeNull();
    expect(pageHeaders({ kind: 'app' }).get('x-frame-options')).toBe('DENY');
  });

  it('adds the fixed protections, and noindex on agent pages only', () => {
    const headers = pageHeaders({ kind: 'agent', slug: 'x', embed: false });
    expect(headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('permissions-policy')).toBe('camera=(), microphone=(), geolocation=()');
    expect(headers.get('x-robots-tag')).toBe('noindex');
    expect(pageHeaders({ kind: 'app' }).get('x-robots-tag')).toBeNull();
  });
});

describe('head injection', () => {
  const page = `<html><head>${AGENT_HEAD_MARKER}</head></html>`;
  it('puts the escaped name in the title and the link preview', () => {
    const out = injectHead(page, {
      name: '"><img src=x onerror=alert(1)>',
      greeting: "It's <b>me</b>",
    });
    expect(out).not.toContain('<img');
    expect(out).toContain('<title>&quot;&gt;&lt;img src=x onerror=alert(1)&gt;</title>');
    expect(out).toContain('og:title');
    expect(out).toContain('It&#39;s &lt;b&gt;me&lt;/b&gt;');
  });

  it('removes the marker when there is no agent', () => {
    expect(injectHead(page, undefined)).toBe('<html><head></head></html>');
  });

  it('does not treat the name as a replacement pattern', () => {
    expect(injectHead(page, { name: "$& $' $`", greeting: 'x' })).toContain('$&amp;');
  });
});

describe('guide agents', () => {
  it('keeps well-formed pairs only', () => {
    expect(
      parseGuides('en:abcdefghjk ko:mnpqrstuvw bad en:short fr:abcdefghjk en:ABCDEFGHJK'),
    ).toEqual(['en:abcdefghjk', 'ko:mnpqrstuvw']);
    expect(parseGuides('')).toEqual([]);
    expect(parseGuides(undefined)).toEqual([]);
  });

  it('writes a meta tag, or nothing', () => {
    const html = `<head>${GUIDE_MARKER}</head>`;
    expect(injectGuide(html, ['en:abcdefghjk', 'ko:mnpqrstuvw'])).toBe(
      '<head><meta name="desk-guide" content="en:abcdefghjk ko:mnpqrstuvw"></head>',
    );
    expect(injectGuide(html, [])).toBe('<head></head>');
  });
});

describe('servePage', () => {
  const assets = {
    fetch: async (request: Request) => {
      const file = new URL(request.url).pathname;
      const marker = file === '/chat.html' ? AGENT_HEAD_MARKER : GUIDE_MARKER;
      return new Response(`<head>${marker}</head>${file}`);
    },
  };
  const nobody = async () => undefined;
  const ask = (path: string, acceptLanguage = 'en') =>
    new Request(`https://desk.test${path}`, { headers: { 'accept-language': acceptLanguage } });
  const serve = (path: string, acceptLanguage?: string, guides: string[] = []) => {
    const request = ask(path, acceptLanguage);
    return servePage(routePage(new URL(request.url))!, request, assets, nobody, guides);
  };

  it.each([
    ['/', 'ko-KR,en;q=0.5', '/landing-ko.html', 'accept-language'],
    ['/', 'fr', '/landing-en.html', 'accept-language'],
    ['/terms', 'ko', '/terms-ko.html', 'accept-language'],
    // An address that says the language is the same page for everybody.
    ['/en', 'ko', '/landing-en.html', null],
    ['/privacy?lang=ko', 'en', '/privacy-ko.html', null],
  ])('serves %s to a reader of %s from %s', async (path, language, file, vary) => {
    const response = await serve(path, language);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(file);
    expect(response.headers.get('vary')).toBe(vary);
    expect(response.headers.get('content-language')).toBe(file.includes('-ko.') ? 'ko' : 'en');
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });

  it('names the guide agents on the front page and in the shell', async () => {
    for (const path of ['/', '/ko', '/app'])
      expect(await (await serve(path, 'en', ['en:abcdefghjk'])).text()).toContain(
        '<meta name="desk-guide" content="en:abcdefghjk">',
      );
    expect(await (await serve('/ko')).text()).not.toContain('desk-guide');
  });

  it('answers 404 with the site itself where there is no page', async () => {
    const response = await serve('/nowhere');
    expect(response.status).toBe(404);
    expect(await response.text()).toContain('/index.html');
  });

  it('answers 404 with the same page for an agent that is not public', async () => {
    const response = await serve('/a/abcdefghjk');
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('<head></head>/chat.html');
    const bad = await servePage(
      { kind: 'agent', slug: '../x', embed: false },
      ask('/a/x'),
      assets,
      async () => ({ name: 'n', greeting: 'g' }),
    );
    expect(bad.status).toBe(404);
  });

  it('names a public agent', async () => {
    const response = await servePage(
      { kind: 'agent', slug: 'abcdefghjk', embed: true },
      ask('/a/abcdefghjk?embed=1'),
      assets,
      async () => ({ name: 'Mina', greeting: 'Hi' }),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<title>Mina</title>');
    expect(response.headers.get('content-security-policy')).toContain('frame-ancestors https:');
  });
});
