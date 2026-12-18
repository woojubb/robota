import { LOCALES, type TLocale } from '../shared/contract';

const isLocale = (value: unknown): value is TLocale => LOCALES.includes(value as TLocale);

interface ILocaleSources {
  /** The query string: `?lang=` wins over everything. */
  search: string;
  /** What the address itself says, such as `/ko`. */
  path?: string;
  /** The person's own earlier choice. */
  saved?: string | null;
  /** The language the content is in, where the page belongs to somebody else. */
  content?: TLocale;
  /** The browser's languages, most wanted first. */
  browser: readonly string[];
}

/** The language of the page: what was asked for now, then earlier, then what the browser prefers. */
export function pickLocale({ search, path, saved, content, browser }: ILocaleSources): TLocale {
  const asked = new URLSearchParams(search).get('lang');
  if (isLocale(asked)) return asked;
  const fromPath = path?.split('/')[1];
  if (isLocale(fromPath)) return fromPath;
  if (isLocale(saved)) return saved;
  if (content) return content;
  return browser.map((tag) => tag.split('-')[0]?.toLowerCase()).find(isLocale) ?? 'en';
}

/** Storage that may be missing (private windows, frames without storage): then nothing is remembered. */
export function readStored(kind: 'local' | 'session', key: string): string | null {
  try {
    return (kind === 'local' ? localStorage : sessionStorage).getItem(key);
  } catch {
    return null;
  }
}
export function writeStored(kind: 'local' | 'session', key: string, value: string | null): void {
  try {
    const storage = kind === 'local' ? localStorage : sessionStorage;
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
  } catch {
    // Nothing is remembered; the page still works.
  }
}
