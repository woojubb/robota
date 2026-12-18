import type { TLocale } from './contract';

/** The public pages, built as complete HTML in each language, so they read before any script runs. */
export const STATIC_PAGES = ['landing', 'terms', 'privacy'] as const;
export type TStaticPage = (typeof STATIC_PAGES)[number];

/** The built file of a page in a language. */
export const staticFile = (page: TStaticPage, locale: TLocale) => `${page}-${locale}.html`;

/** The address of a page, in a language of its own or in the reader's. */
export function staticPath(page: TStaticPage, locale?: TLocale): string {
  if (page === 'landing') return `/${locale ?? ''}`;
  return locale ? `/${page}?lang=${locale}` : `/${page}`;
}
