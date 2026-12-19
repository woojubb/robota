/** Draws the pages outside as the browser would first draw them, with a head of their own. */
import {
  escapeHtml,
  pageHead,
  siteFiles,
  type IDrawnPage,
  type IPageHead,
} from '@robota-sdk/service-kit';
import { StrictMode } from 'react';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';

import { LOCALES, type TLocale } from '../../shared/contract';
import { PUBLIC_PAGES, UNLISTED_PAGES, type TStaticPage } from '../../shared/static-pages';
import { LocaleContext } from '../app/words';
import { Landing } from '../site/Landing';
import { LegalPage, legalWords } from '../site/LegalPage';
import { Missing } from '../site/Missing';
import { siteWords } from '../site/words';

function headOf(page: TStaticPage, locale: TLocale, origin: string): string {
  const { brand: siteName, head, missing } = siteWords[locale];
  if (page === 'missing') return `<title>${escapeHtml(`${missing.title} · ${siteName}`)}</title>`;
  const { title, description }: Pick<IPageHead, 'title' | 'description'> =
    page === 'landing'
      ? head
      : {
          title: `${legalWords[locale][page].title} · ${siteName}`,
          description: legalWords[locale][page].intro,
        };
  return pageHead(
    { origin, page, locale, locales: LOCALES },
    {
      title,
      description,
      siteName,
      picture: { file: `preview-${locale}.png`, alt: head.imageAlt },
    },
  );
}

function Page({ page }: { page: TStaticPage }) {
  if (page === 'landing') return <Landing onSignedIn={() => undefined} />;
  if (page === 'missing') return <Missing />;
  return <LegalPage name={page} />;
}

/** `origin` is where the service lives, which search engines and link previews need in full. */
export function renderPage(page: TStaticPage, locale: TLocale, origin: string): IDrawnPage {
  const body = (
    <StrictMode>
      <LocaleContext value={locale}>
        <Page page={page} />
      </LocaleContext>
    </StrictMode>
  );
  return {
    head: headOf(page, locale, origin),
    body: page === 'landing' ? renderToString(body) : renderToStaticMarkup(body),
  };
}

export const renderSite = (input: { origin: string; shell: string }) =>
  siteFiles<TStaticPage, TLocale>({
    ...input,
    headMarker: '<!--head-->',
    locales: LOCALES,
    pages: PUBLIC_PAGES,
    unlisted: UNLISTED_PAGES,
    draw: (page, locale) => renderPage(page, locale, input.origin),
    // Everything but the first page is only read, so it loads no script.
    scripts: (page) => page === 'landing',
    closed: ['/api/', '/app'],
  });
