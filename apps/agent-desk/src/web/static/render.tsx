import { pageHead, siteFiles, type IDrawnPage } from '@robota-sdk/service-kit';
import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';

import { LOCALES, type TLocale } from '../../shared/contract';
import { STATIC_PAGES, staticPath, type TStaticPage } from '../../shared/static-pages';
import en from '../messages/en.json?site';
import ko from '../messages/ko.json?site';
import LegalPage, { LEGAL_TEXTS } from '../site/LegalPage';
import { GivenAddress } from '../site/router';
import { Site } from '../site/Site';

const MESSAGES = { en, ko };

function headOf(page: TStaticPage, locale: TLocale, origin: string): string {
  const { common, site, landing } = MESSAGES[locale];
  const at = { origin, page, locale, locales: LOCALES };
  const siteName = common.brand;
  if (page === 'landing')
    return pageHead(at, {
      title: site.title,
      description: site.description,
      siteName,
      sharedTitle: landing.title,
      picture: { file: `og-${locale}.png`, alt: site.imageAlt },
    });
  const { title, intro } = LEGAL_TEXTS[locale][page];
  return pageHead(at, {
    title: `${title} · ${siteName}`,
    description: intro,
    siteName,
    sharedTitle: title,
  });
}

/**
 * A public page as the browser would first draw it, so the script can take it over as it is. `origin` is the
 * service's own address: what search engines and link previews are told, wherever this runs.
 */
export function renderPage(page: TStaticPage, locale: TLocale, origin: string): IDrawnPage {
  return {
    head: headOf(page, locale, origin),
    body: renderToString(
      <GivenAddress value={staticPath(page, locale)}>
        <StrictMode>
          <Site LegalPage={LegalPage} />
        </StrictMode>
      </GivenAddress>,
    ),
  };
}

export const renderSite = (input: { origin: string; shell: string }) =>
  siteFiles<TStaticPage, TLocale>({
    ...input,
    headMarker: '<title>Robota Front Desk</title>',
    locales: LOCALES,
    pages: STATIC_PAGES,
    draw: (page, locale) => renderPage(page, locale, input.origin),
  });
