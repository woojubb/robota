/** A moment as the person's clock shows it. */
import { fill } from '@robota-sdk/service-kit';

import type { TLocale } from '../../../shared/contract';
import { zonedParts } from '../../time/zone';
import { words } from '.';

export interface IClock {
  zone: string;
  locale: TLocale;
}

const TAGS: Readonly<Record<TLocale, string>> = { ko: 'ko-KR', en: 'en-US' };

function shown(at: number, { zone, locale }: IClock, how: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(TAGS[locale], { timeZone: zone, ...how })
    .format(at)
    .replace(/\s/gu, ' ');
}

/** The day and the time. */
export function momentOf(at: number, clock: IClock): string {
  return fill(words[clock.locale].moment, {
    date: shown(at, clock, { month: 'long', day: 'numeric', weekday: 'long' }),
    time: shown(at, clock, { hour: 'numeric', minute: '2-digit' }),
  });
}

/** The time alone, and the day with it when that is not today. */
export function timeOf(at: number, now: number, clock: IClock): string {
  return zonedParts(at, clock.zone).date === zonedParts(now, clock.zone).date
    ? shown(at, clock, { hour: 'numeric', minute: '2-digit' })
    : momentOf(at, clock);
}
