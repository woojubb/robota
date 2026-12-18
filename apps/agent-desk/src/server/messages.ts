/** The service's own words for the people it writes to, by language. */
import type { TLocale } from '../shared/contract';
import en from './messages/en.json';
import ko from './messages/ko.json';

export type TCatalog = typeof en;
const CATALOGS: Record<TLocale, TCatalog> = { en, ko };

export function catalog(locale: TLocale): TCatalog {
  return CATALOGS[locale] ?? en;
}
