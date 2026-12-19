/** The pages outside, built ahead as complete HTML in each language: their files and addresses. */
import type { TLocale } from './contract';

/** `missing` answers an unknown address and has none of its own. */
export const STATIC_PAGES = ['landing', 'terms', 'privacy', 'missing'] as const;
export type TStaticPage = (typeof STATIC_PAGES)[number];

export const PUBLIC_PAGES = ['landing', 'terms', 'privacy'] as const;
export type TPublicPage = (typeof PUBLIC_PAGES)[number];

export const staticFile = (page: TStaticPage, locale: TLocale) => `${page}-${locale}.html`;

/** The address of a page in one language, or in the one the reader's browser prefers. */
export function staticPath(page: TPublicPage, locale?: TLocale): string {
  if (page === 'landing') return `/${locale ?? ''}`;
  return locale ? `/${page}?lang=${locale}` : `/${page}`;
}
