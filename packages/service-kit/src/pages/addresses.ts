/** The public pages of a service, each built ahead as one file for each language: their files and addresses. */

/** The one at the root, and at the name of each language. */
export const FRONT_PAGE = 'landing';

export const staticFile = (page: string, locale: string): string => `${page}-${locale}.html`;

/** The address of a page in one language, or in the one the reader's browser prefers. */
export function staticPath(page: string, locale?: string): string {
  if (page === FRONT_PAGE) return `/${locale ?? ''}`;
  return locale ? `/${page}?lang=${locale}` : `/${page}`;
}

/** Which page and which language an address names; `path` is without the slashes at its end. */
export function staticPageAt<TPage extends string, TLocale extends string>(
  url: URL,
  { pages, locales }: { pages: readonly TPage[]; locales: readonly TLocale[] },
): { path: string; page?: TPage; locale?: TLocale } {
  const path = url.pathname.replace(/(?<=.)\/+$/u, '');
  const named = path.slice(1);
  const inPath = locales.find((locale) => locale === named);
  const wanted = path === '/' || inPath ? FRONT_PAGE : named === FRONT_PAGE ? undefined : named;
  const page = pages.find((name) => name === wanted);
  // What the query asks for wins, in the order a page's own script follows.
  const locale = locales.find((name) => name === url.searchParams.get('lang')) ?? inPath;
  return { path, ...(page ? { page } : {}), ...(locale ? { locale } : {}) };
}
