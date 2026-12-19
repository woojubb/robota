/** Draws the pages outside as the browser would first draw them, with a head of their own. */
import { StrictMode } from 'react';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';

import { LOCALES, type TLocale } from '../../shared/contract';
import { PUBLIC_PAGES, staticPath, type TStaticPage } from '../../shared/static-pages';
import { LocaleContext } from '../app/words';
import { Landing } from '../site/Landing';
import { LegalPage, legalWords } from '../site/LegalPage';
import { Missing } from '../site/Missing';
import { siteWords } from '../site/words';

const OPEN_GRAPH_LOCALE: Record<TLocale, string> = { ko: 'ko_KR', en: 'en_US' };

function titleOf(page: TStaticPage, locale: TLocale): { title: string; description: string } {
  const { brand, head, missing } = siteWords[locale];
  if (page === 'landing') return head;
  if (page === 'missing')
    return { title: `${missing.title} · ${brand}`, description: missing.text };
  const { title, intro } = legalWords[locale][page];
  return { title: `${title} · ${brand}`, description: intro };
}

/** `origin` is where the service lives, which search engines and link previews need in full. */
function Head({ page, locale, origin }: { page: TStaticPage; locale: TLocale; origin: string }) {
  const { title, description } = titleOf(page, locale);
  const { brand, head } = siteWords[locale];
  if (page === 'missing') return <title>{title}</title>;
  const address = origin + staticPath(page, locale);
  return (
    <>
      <title>{title}</title>
      <meta name="description" content={description} />
      <link rel="canonical" href={address} />
      {LOCALES.map((name) => (
        <link key={name} rel="alternate" hrefLang={name} href={origin + staticPath(page, name)} />
      ))}
      <link rel="alternate" hrefLang="x-default" href={origin + staticPath(page)} />
      <meta property="og:type" content="website" />
      <meta property="og:site_name" content={brand} />
      <meta property="og:locale" content={OPEN_GRAPH_LOCALE[locale]} />
      <meta property="og:url" content={address} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={description} />
      <meta property="og:image" content={`${origin}/preview-${locale}.png`} />
      <meta property="og:image:width" content="1200" />
      <meta property="og:image:height" content="630" />
      <meta property="og:image:alt" content={head.imageAlt} />
      <meta name="twitter:card" content="summary_large_image" />
    </>
  );
}

function Page({ page }: { page: TStaticPage }) {
  if (page === 'landing') return <Landing onSignedIn={() => undefined} />;
  if (page === 'missing') return <Missing />;
  return <LegalPage name={page} />;
}

export interface IRenderedPage {
  head: string;
  body: string;
}

export function renderPage(page: TStaticPage, locale: TLocale, origin: string): IRenderedPage {
  const body = (
    <StrictMode>
      <LocaleContext value={locale}>
        <Page page={page} />
      </LocaleContext>
    </StrictMode>
  );
  return {
    head: renderToStaticMarkup(<Head page={page} locale={locale} origin={origin} />),
    // Only the first page has a script that takes it over.
    body: page === 'landing' ? renderToString(body) : renderToStaticMarkup(body),
  };
}

export function renderSitemap(origin: string): string {
  const entries = PUBLIC_PAGES.flatMap((page) => {
    const links = [...LOCALES, undefined]
      .map(
        (name) =>
          `<xhtml:link rel="alternate" hreflang="${name ?? 'x-default'}" href="${origin}${staticPath(page, name)}"/>`,
      )
      .join('');
    return LOCALES.map(
      (name) => `<url><loc>${origin}${staticPath(page, name)}</loc>${links}</url>`,
    );
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...entries,
    '</urlset>',
    '',
  ].join('\n');
}

export const renderRobots = (origin: string) =>
  [
    'User-agent: *',
    'Disallow: /api/',
    'Disallow: /app',
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ].join('\n');
