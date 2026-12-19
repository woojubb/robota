/** Dates and times as the person's own clock shows them. */
import type { TLocale } from '../../shared/contract';

const DAY_MS = 86_400_000;
const tag = (locale: TLocale) => (locale === 'ko' ? 'ko-KR' : 'en-US');

/** `9:41` and `19:00`: short enough for the line of time. */
export function clock(at: string, zone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: 'numeric',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(new Date(at))
    .replace(/^0(?=\d)/u, '');
}

/** YYYY-MM-DD in the person's zone. */
export function dateOf(at: string | number, zone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(at));
}

/** Days from today to that date: 0 is today, 1 tomorrow, -1 yesterday. */
export function daysUntil(date: string, now: number, zone: string): number {
  return Math.round((Date.parse(date) - Date.parse(dateOf(now, zone))) / DAY_MS);
}

/** A date in words, with its weekday. */
export function longDate(date: string, locale: TLocale): string {
  return new Intl.DateTimeFormat(tag(locale), {
    timeZone: 'UTC',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(new Date(`${date}T00:00:00Z`));
}

/** A time of day in words, such as an hour in the morning. */
export function longTime(time: string, locale: TLocale): string {
  return new Intl.DateTimeFormat(tag(locale), {
    timeZone: 'UTC',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(`2026-01-01T${time}:00Z`));
}

/** The amounts of a day are counted from midnight to midnight of UTC. */
export const nextDay = (now: number): string =>
  new Date((Math.floor(now / DAY_MS) + 1) * DAY_MS).toISOString();
