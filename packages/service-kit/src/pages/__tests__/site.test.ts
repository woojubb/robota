import { describe, expect, it } from 'vitest';

import { fillShell, pageHead, siteFiles } from '../../index.js';

const shell =
  '<html lang="en"><head><!--head--><script type="module" crossorigin src="/a.js"></script><link rel="modulepreload" crossorigin href="/b.js"><link rel="stylesheet" href="/c.css"></head><body><div id="root"></div><noscript\n>Needs a script.</noscript\n></body></html>';
const drawn = { head: '<title>T</title>', body: '<h1>$&</h1>' };
const fill = (page: Partial<Parameters<typeof fillShell>[1]> = {}, html = shell) =>
  fillShell(html, { ...drawn, locale: 'ko', headMarker: '<!--head-->', scripts: true, ...page });

describe('the html of a page', () => {
  it('gets the language, the head and the content, as they are', () => {
    const html = fill();
    expect(html).toContain('<html lang="ko"><head><title>T</title><script');
    expect(html).toContain('<div id="root"><h1>$&</h1></div>');
  });

  it('keeps document attributes when localizing a static shell', () => {
    const themed = shell.replace('<html lang="en">', '<html lang="en" data-theme="day">');
    expect(fill({ scripts: false }, themed)).toContain('<html lang="ko" data-theme="day">');
  });

  it('says nothing of a missing script, because it reads without one', () => {
    expect(fill()).not.toContain('noscript');
  });

  it('loads a script only where there is something to do', () => {
    const html = fill({ scripts: false });
    expect(html).not.toMatch(/script|modulepreload/u);
    expect(html).toContain('/c.css');
  });

  it('is not made from html that lacks a place for it', () => {
    expect(() => fill({}, '<html>')).toThrow('exactly one');
    expect(() => fill({ headMarker: '<title>' })).toThrow('exactly one <title>');
  });
});

describe('what others are told of a page', () => {
  const at = { origin: 'https://a.test', page: 'terms', locale: 'ko', locales: ['ko', 'en'] };
  const said = { title: 'Terms "&" more', description: 'What holds', siteName: 'A' };

  it('is its address, its other languages and its words, escaped', () => {
    const head = pageHead(at, { ...said, sharedTitle: 'Terms' });
    expect(head).toContain('<title>Terms &quot;&amp;&quot; more</title>');
    expect(head).toContain('<link rel="canonical" href="https://a.test/terms?lang=ko"/>');
    expect(head).toContain(
      '<link rel="alternate" hrefLang="en" href="https://a.test/terms?lang=en"/>',
    );
    expect(head).toContain('hrefLang="x-default" href="https://a.test/terms"/>');
    expect(head).toContain('<meta property="og:title" content="Terms"/>');
    expect(head).toContain('<meta property="og:locale" content="ko_KR"/>');
    expect(head).toContain('<meta name="twitter:card" content="summary"/>');
    expect(head).not.toContain('og:image');
  });

  it('shows a picture where there is one', () => {
    const head = pageHead(
      { ...at, locale: 'en' },
      { ...said, picture: { file: 'p-en.png', alt: 'A page' } },
    );
    expect(head).toContain('<meta property="og:image" content="https://a.test/p-en.png"/>');
    expect(head).toContain('<meta property="og:image:alt" content="A page"/>');
    expect(head).toContain('content="en_US"');
    expect(head).toContain('summary_large_image');
  });
});

describe('the files of a site', () => {
  const site = {
    origin: 'https://a.test',
    shell,
    headMarker: '<!--head-->',
    locales: ['ko', 'en'],
    pages: ['landing', 'terms'],
    draw: (page: string, locale: string) => ({ head: '', body: `${page} ${locale}` }),
  };
  const files = (more: object = {}) =>
    new Map(siteFiles({ ...site, ...more }).map(({ fileName, source }) => [fileName, source]));

  it('are every page in every language, and a list of their addresses', () => {
    const made = files();
    expect([...made.keys()]).toEqual([
      'landing-ko.html',
      'landing-en.html',
      'terms-ko.html',
      'terms-en.html',
      'sitemap.xml',
    ]);
    expect(made.get('terms-en.html')).toContain('>terms en<');
    const listed = [...(made.get('sitemap.xml') ?? '').matchAll(/<loc>([^<]+)</gu)];
    expect(listed.map(([, address]) => address)).toEqual([
      'https://a.test/ko',
      'https://a.test/en',
      'https://a.test/terms?lang=ko',
      'https://a.test/terms?lang=en',
    ]);
  });

  it('may hold a page without an address, pages without a script, and what is closed to search', () => {
    const made = files({
      unlisted: ['missing'],
      scripts: (page: string) => page === 'landing',
      closed: ['/api/', '/app'],
    });
    expect(made.get('missing-ko.html')).toContain('>missing ko<');
    expect(made.get('sitemap.xml')).not.toContain('missing');
    expect(made.get('landing-ko.html')).toContain('/a.js');
    expect(made.get('terms-ko.html')).not.toContain('/a.js');
    expect(made.get('robots.txt')).toBe(
      'User-agent: *\nDisallow: /api/\nDisallow: /app\n\nSitemap: https://a.test/sitemap.xml\n',
    );
  });
});
