import { describe, expect, it } from 'vitest';

import { LIMITS, LOCALES } from '../../../shared/contract';
import { PUBLIC_PAGES, UNLISTED_PAGES, staticPath } from '../../../shared/static-pages';
import { legalWords } from '../../site/LegalPage';
import { siteWords } from '../../site/words';
import shell from '../../site/site.html?raw';
import { renderPage, renderSite } from '../render';

const ORIGIN = 'https://assistant.test';
const pages = [...PUBLIC_PAGES, ...UNLISTED_PAGES].flatMap((page) =>
  LOCALES.map((locale) => ({ page, locale })),
);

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
    },
  );

  it.each(LOCALES)('credits the forecast sources and links the license in %s', (locale) => {
    const { body } = renderPage('landing', locale, ORIGIN);
    expect(body).toContain(
      'href="https://api.met.no/weatherapi/locationforecast/2.0/documentation"',
    );
    expect(body).toContain('href="https://creativecommons.org/licenses/by/4.0/"');
    expect(body).toContain('href="https://www.data.go.kr/data/15084084/openapi.do"');
  });

  it.each(LOCALES)(
    'discloses temporary search restrictions and weather services in %s',
    (locale) => {
      const { body } = renderPage('terms', locale, ORIGIN);
      expect(body).toContain('href="https://api-dashboard.search.brave.com/terms-of-service"');
      const privacy = renderPage('privacy', locale, ORIGIN).body;
      expect(privacy).toContain('Brave');
      expect(privacy).toContain('MET Norway');
      expect(privacy).toContain(siteWords[locale].questions.kma);
    },
  );

  it('states the real days in the privacy text', () => {
    for (const locale of LOCALES)
      expect(renderPage('privacy', locale, ORIGIN).body).toContain(`${LIMITS.sessionDays}`);
  });
});

describe('the files of the build', () => {
  const files = new Map(
    renderSite({ origin: ORIGIN, shell }).map(({ fileName, source }) => [fileName, source]),
  );

  it('are every page in both languages, with a script only on the first', () => {
    for (const { page, locale } of pages) {
      const html = files.get(`${page}-${locale}.html`) ?? '';
      expect(html).toContain(`<html lang="${locale}" data-pd-palette="blue">`);
      expect(html.includes('<script')).toBe(page === 'landing');
    }
  });

  it('tell search engines what there is to find, and what is not for them', () => {
    const listed = files.get('sitemap.xml') ?? '';
    for (const page of PUBLIC_PAGES)
      expect(listed).toContain(`<loc>${ORIGIN}${staticPath(page, 'ko')}</loc>`);
    expect(listed).not.toContain('missing');
    expect(files.get('robots.txt')).toMatch(/Disallow: \/api\/\nDisallow: \/app\n/u);
  });
});
