/** The language a page is answered in. */

export interface ILanguageChoice<TLocale extends string> {
  locales: readonly TLocale[];
  /** For a browser that names other languages only. */
  other: TLocale;
  /** For one that names none at all; `other` when left out. */
  none?: TLocale;
}

/** The language a browser prefers among those there are, by its `accept-language`. */
export function preferredLocale<TLocale extends string>(
  accepted: string | null,
  { locales, other, none = other }: ILanguageChoice<TLocale>,
): TLocale {
  const wanted = (accepted ?? '')
    .split(',')
    .map((entry) => {
      const [tag = '', ...parameters] = entry.split(';').map((part) => part.trim().toLowerCase());
      const weight = parameters.find((parameter) => parameter.startsWith('q='))?.slice(2);
      return { tag, weight: weight === undefined ? 1 : Number(weight) };
    })
    .filter(({ tag }) => tag !== '' && tag !== '*');
  if (wanted.length === 0) return none;
  const ours = wanted
    .map(({ tag, weight }) => ({
      locale: locales.find((locale) => locale === tag.split('-')[0]),
      weight,
    }))
    .filter(({ locale, weight }) => locale && weight > 0)
    .sort((one, next) => next.weight - one.weight);
  return ours[0]?.locale ?? other;
}

/** The language the address asks for, else the browser's, with the headers that say which and why. */
export function languageOf<TLocale extends string>(
  request: Request,
  asked: TLocale | undefined,
  choice: ILanguageChoice<TLocale>,
): { locale: TLocale; headers: Record<string, string> } {
  const locale = asked ?? preferredLocale(request.headers.get('accept-language'), choice);
  return {
    locale,
    headers: { 'content-language': locale, ...(asked ? {} : { vary: 'accept-language' }) },
  };
}
