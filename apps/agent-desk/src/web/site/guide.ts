import type { TLocale } from '../../shared/contract';

/**
 * The published agent that answers on the front page: `locale:slug` pairs the server writes into the
 * page. The one in the page's language, or else any other one.
 */
export function readGuide(content: string, locale: TLocale): string | undefined {
  const guides = new Map(
    content
      .split(/\s+/u)
      .map((pair) => pair.split(':'))
      .filter(([language, slug]) => language && slug)
      .map(([language, slug]) => [language, slug] as [string, string]),
  );
  return guides.get(locale) ?? guides.values().next().value;
}

export function guideFor(locale: TLocale): string | undefined {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="desk-guide"]');
  return readGuide(meta?.content ?? '', locale);
}
