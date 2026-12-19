/** When something is and how often, said as on the person's own days. */
import { useEffect, useState } from 'react';

import type { IEntryView, IRepeat, TLocale } from '../../shared/contract';
import { useDesk } from '../app/desk';
import { clock, dateOf, daysUntil, longTime } from '../app/times';
import { fill, useLocale, useWords } from '../app/words';
import { words } from '../messages/agenda';

const MINUTE_MS = 60_000;
const DAYS_A_WEEK = 7;
const [HOUR, DAY] = [60, 1_440];

/** The time now, again every minute, so that an open page moves on with the day. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** A date and a time as the wall clock of a zone shows them, ready for a form. */
export interface IWall {
  date: string;
  time: string;
}
export const wallOf = (at: string | number, zone: string): IWall => ({
  date: dateOf(at, zone),
  time: clock(new Date(at).toISOString(), zone).padStart(5, '0'),
});

function inWords(date: string, locale: TLocale, options: Intl.DateTimeFormatOptions): string {
  const tag = locale === 'ko' ? 'ko-KR' : 'en-US';
  return new Intl.DateTimeFormat(tag, { timeZone: 'UTC', ...options }).format(
    new Date(`${date}T00:00:00Z`),
  );
}

/** ISO weekdays: Monday is 1. The first Monday of 2026 was the 5th of January. */
export const weekdayName = (day: number, locale: TLocale): string =>
  inWords(`2026-01-${String(day + 4).padStart(2, '0')}`, locale, { weekday: 'short' });

export interface ITimes {
  now: number;
  zone: string;
  /** A date alone, with the year when it is another one. */
  date(date: string): string;
  /** Today, tomorrow, a weekday within the week, else the date. */
  day(date: string): string;
  when(wall: IWall): string;
  /** As `when`, but only the time when it is today. */
  soon(at: string): string;
  /** How long before an appointment it is said. */
  before(minutes: number): string;
  /** How often; `named` also says on which day when it is only one. */
  often(entry: Pick<IEntryView, 'kind'> & { repeat?: IRepeat | null }, named?: boolean): string;
}

export function useTimes(): ITimes {
  const { zone } = useDesk().profile;
  const locale = useLocale();
  const t = useWords(words);
  const now = useNow();

  const date = (day: string) =>
    inWords(day, locale, {
      month: 'long',
      day: 'numeric',
      ...(day.slice(0, 4) === dateOf(now, zone).slice(0, 4) ? {} : { year: 'numeric' }),
    });
  function day(of: string): string {
    const away = daysUntil(of, now, zone);
    if (away === 0) return t.today;
    if (away === 1) return t.tomorrow;
    if (away === -1) return t.yesterday;
    return away > 0 && away < DAYS_A_WEEK ? inWords(of, locale, { weekday: 'long' }) : date(of);
  }
  const when = (wall: IWall) =>
    wall.time
      ? fill(t.when, { day: day(wall.date), time: longTime(wall.time, locale) })
      : day(wall.date);
  return {
    now,
    zone,
    date,
    day,
    when,
    soon(at) {
      const wall = wallOf(at, zone);
      return daysUntil(wall.date, now, zone) === 0 ? longTime(wall.time, locale) : when(wall);
    },
    before(minutes) {
      const { leads } = t.form;
      if (minutes === 0) return leads.none;
      if (minutes % DAY === 0) return fill(leads.days, { n: minutes / DAY });
      return minutes % HOUR === 0
        ? fill(leads.hours, { n: minutes / HOUR })
        : fill(leads.minutes, { n: minutes });
    },
    often({ kind, repeat }, named = false) {
      if (kind === 'todo') return t.often.todo;
      if (!repeat) return t.often.once;
      const days = repeat.every === 'week' ? (repeat.days ?? []) : [];
      return days.length > (named ? 0 : 1)
        ? fill(t.often.weekOn, { days: days.map((one) => weekdayName(one, locale)).join(', ') })
        : t.often[repeat.every];
    },
  };
}
