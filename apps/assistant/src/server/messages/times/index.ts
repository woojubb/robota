/**
 * How a sentence says a date and a time: as people say them and not as a clock shows them, in one way
 * wherever the app speaks. The page shows clock times beside its entries; that is not a sentence.
 */
import { fill } from '@robota-sdk/service-kit';

import type { TLocale } from '../../../shared/contract';
import { zonedParts } from '../../time/zone';
import type { TWords } from '../catalog';
import en from './en.json';
import ko from './ko.json';

const words: TWords<typeof ko> = { ko, en };
const TAGS: Readonly<Record<TLocale, string>> = { ko: 'ko-KR', en: 'en-US' };

/** The clock a moment is read from, and the language it is said in. */
export interface IClock {
  zone: string;
  locale: TLocale;
}

/** The hour with the part of the day, and the minutes only when there are any. */
export function sayTime(time: string, locale: TLocale): string {
  const { parts, exact, whole, half, other } = words[locale];
  const named = (exact as Readonly<Record<string, string>>)[time];
  if (named) return named;
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  return fill(minute === 0 ? whole : minute === 30 ? half : other, {
    part: parts.findLast(({ from }) => hour >= from)?.name ?? '',
    hour: String(hour % 12 || 12),
    minute: String(minute),
    padded: String(minute).padStart(2, '0'),
  });
}

export function sayDate(date: string, locale: TLocale): string {
  return new Intl.DateTimeFormat(TAGS[locale], {
    timeZone: 'UTC',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(new Date(`${date}T00:00:00Z`));
}

/** The day and the time. */
export function sayMoment(at: number, { zone, locale }: IClock): string {
  const { date, time } = zonedParts(at, zone);
  return fill(words[locale].moment, { date: sayDate(date, locale), time: sayTime(time, locale) });
}

/** The time alone, and the day with it when that is not today. */
export function sayNear(at: number, now: number, clock: IClock): string {
  const { date, time } = zonedParts(at, clock.zone);
  return date === zonedParts(now, clock.zone).date
    ? sayTime(time, clock.locale)
    : sayMoment(at, clock);
}
