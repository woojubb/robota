import { StrictMode } from 'react';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';

import { LOCALES, type TLocale } from '../../shared/contract';
import { STATIC_PAGES, staticPath, type TStaticPage } from '../../shared/static-pages';
import en from '../messages/en.json?site';
import ko from '../messages/ko.json?site';
import LegalPage, { LEGAL_TEXTS } from '../site/LegalPage';
import { GivenAddress } from '../site/router';
import { Site } from '../site/Site';

/** The service's own address: what search engines and link previews are told, wherever this runs. */
const ORIGIN = 'https://frontdesk.robota.io';
const MESSAGES = { en, ko };
const OPEN_GRAPH_LOCALE: Record<TLocale, string> = { en: 'en_US', ko: 'ko_KR' };
const IMAGE_SIZE = { width: 1200, height: 630 };

function Head({ page, locale }: { page: TStaticPage; locale: TLocale }) {
  const { common, site, landing } = MESSAGES[locale];
  const front = page === 'landing';
  const legal = front ? undefined : LEGAL_TEXTS[locale][page];
  const title = legal ? `${legal.title} · ${common.brand}` : site.title;
  const description = legal ? legal.intro : site.description;
  const address = ORIGIN + staticPath(page, locale);
  return (
    <>
      <title>{title}</title>
      <meta name="description" content={description} />
      <link rel="canonical" href={address} />
      {LOCALES.map((name) => (
        <link key={name} rel="alternate" hrefLang={name} href={ORIGIN + staticPath(page, name)} />
      ))}
      <link rel="alternate" hrefLang="x-default" href={ORIGIN + staticPath(page)} />
      <meta property="og:type" content="website" />
      <meta property="og:site_name" content={common.brand} />
      <meta property="og:locale" content={OPEN_GRAPH_LOCALE[locale]} />
      <meta property="og:url" content={address} />
      <meta property="og:title" content={legal?.title ?? landing.title} />
      <meta property="og:description" content={description} />
      {front && (
        <>
          <meta property="og:image" content={`${ORIGIN}/og-${locale}.png`} />
          <meta property="og:image:width" content={String(IMAGE_SIZE.width)} />
          <meta property="og:image:height" content={String(IMAGE_SIZE.height)} />
          <meta property="og:image:alt" content={site.imageAlt} />
        </>
      )}
      <meta name="twitter:card" content={front ? 'summary_large_image' : 'summary'} />
    </>
  );
}

export interface IRenderedPage {
  head: string;
  body: string;
}

/** A public page as the browser would first draw it, so the script can take it over as it is. */
export function renderPage(page: TStaticPage, locale: TLocale): IRenderedPage {
  return {
    head: renderToStaticMarkup(<Head page={page} locale={locale} />),
    body: renderToString(
      <GivenAddress value={staticPath(page, locale)}>
        <StrictMode>
          <Site LegalPage={LegalPage} />
        </StrictMode>
      </GivenAddress>,
    ),
  };
}

export function renderSitemap(): string {
  const links = (page: TStaticPage) =>
    [...LOCALES, undefined]
      .map(
        (name) =>
          `<xhtml:link rel="alternate" hreflang="${name ?? 'x-default'}" href="${ORIGIN}${staticPath(page, name)}"/>`,
      )
      .join('');
  const entries = STATIC_PAGES.flatMap((page) =>
    LOCALES.map((name) => `<url><loc>${ORIGIN}${staticPath(page, name)}</loc>${links(page)}</url>`),
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...entries,
    '</urlset>',
    '',
  ].join('\n');
}
