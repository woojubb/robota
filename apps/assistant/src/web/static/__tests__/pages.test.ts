import { describe, expect, it } from 'vitest';

import { LIMITS, LOCALES } from '../../../shared/contract';
import { PUBLIC_PAGES, STATIC_PAGES, staticPath } from '../../../shared/static-pages';
import { legalWords } from '../../site/LegalPage';
import { siteWords } from '../../site/words';
import { facesFor } from '../fonts';
import { renderPage, renderSitemap } from '../render';
import { fillShell } from '../shell';

const ORIGIN = 'https://assistant.test';
const pages = STATIC_PAGES.flatMap((page) => LOCALES.map((locale) => ({ page, locale })));

/** Every text by its path, in the order of the file. */
const texts = (node: unknown, path = ''): [string, string][] =>
  typeof node === 'object' && node !== null
    ? Object.entries(node).flatMap(([key, value]) => texts(value, `${path}.${key}`))
    : [[path, String(node)]];
const gaps = (text: string) => [...text.matchAll(/\{(\w+)\}/gu)].map(([, name]) => name).sort();

describe('the words of the pages', () => {
  it.each([
    ['site', siteWords],
    ['legal', legalWords],
  ])('are the same in both languages, with the same gaps: %s', (_name, words) => {
    const shape = (tree: unknown) => texts(tree).map(([path, text]) => [path, gaps(text)]);
    expect(shape(words.en)).toEqual(shape(words.ko));
    expect(texts(words).every(([, text]) => text.trim() !== '')).toBe(true);
  });

  it('leave only amounts of the contract to be filled in the terms and the privacy text', () => {
    for (const [, text] of texts(legalWords))
      for (const name of gaps(text)) expect(Object.keys(LIMITS)).toContain(name);
  });
});

describe('each page', () => {
  it.each(pages)('is complete without a script: $page in $locale', ({ page, locale }) => {
    const { head, body } = renderPage(page, locale, ORIGIN);
    expect(body).toContain('<h1');
    expect(body).not.toMatch(/\{\w+\}/u);
    // The policy of the pages refuses both.
    expect(head + body).not.toMatch(/<script|<style|\sstyle=|\son\w+=/u);
    expect(head).toMatch(/<title>[^<]+<\/title>/u);
  });

  it.each(PUBLIC_PAGES.flatMap((page) => LOCALES.map((locale) => ({ page, locale }))))(
    'tells a search engine what it is and where its other language stands: $page in $locale',
    ({ page, locale }) => {
      const { head } = renderPage(page, locale, ORIGIN);
      expect(head).toContain(`<link rel="canonical" href="${ORIGIN}${staticPath(page, locale)}"/>`);
      for (const other of LOCALES)
        expect(head).toContain(`hrefLang="${other}" href="${ORIGIN}${staticPath(page, other)}"`);
      expect(head).toContain(`content="${ORIGIN}/preview-${locale}.png"`);
      expect(renderSitemap(ORIGIN)).toContain(`<loc>${ORIGIN}${staticPath(page, locale)}</loc>`);
    },
  );

  it('states the real days in the privacy text', () => {
    for (const locale of LOCALES)
      expect(renderPage('privacy', locale, ORIGIN).body).toContain(`${LIMITS.sessionDays}`);
  });
});

describe('the HTML of the build', () => {
  const shell =
    '<html lang="en"><head><!--head--><script type="module" crossorigin src="/a.js"></script><link rel="modulepreload" crossorigin href="/b.js"><link rel="stylesheet" href="/c.css"></head><body><div id="root"></div></body></html>';
  const drawn = { head: '<title>T</title>', body: '<h1>$&</h1>' };

  it('gets the language, the head and the content of the page', () => {
    const html = fillShell(shell, 'landing', 'ko', drawn);
    expect(html).toContain('<html lang="ko"><head><title>T</title><script');
    expect(html).toContain('<div id="root"><h1>$&</h1></div>');
  });

  it('loads a script only where there is something to do', () => {
    const html = fillShell(shell, 'terms', 'en', drawn);
    expect(html).not.toMatch(/script|modulepreload/u);
    expect(html).toContain('/c.css');
  });
});

describe('the typeface', () => {
  const face = (name: string, range: string) =>
    `@font-face {\n  src: url(./${name}.woff2) format('woff2'), url(./${name}.woff) format('woff');\n  unicode-range: ${range};\n}`;

  it('comes in the slices the words need', () => {
    const sheet = [
      face('latin', 'U+0000-00FF'),
      face('dash', 'U+2014,U+2026'),
      face('rest', 'U+d723-d728'),
    ].join('\n\n');
    const faces = facesFor(sheet, 'wait\u2026');
    expect(faces).toContain('latin.woff2');
    expect(faces).toContain('dash.woff2');
    expect(faces).not.toMatch(/rest|\.woff\)/u);
  });
});
