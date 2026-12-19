/** Dates and times as a run reads them: always with the weekday, in the person's own zone. */
import { fill } from '@robota-sdk/service-kit';

import { LOCALES, type TLocale } from '../../shared/contract';
import { words } from '../messages/agent';
import { addDays, weekday, zonedParts } from '../time/zone';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const WEEK = 7;

export const dayName = (isoWeekday: number): string => DAYS[isoWeekday - 1] ?? '';

/** `2026-12-19 Sat` */
export const dated = (date: string): string => `${date} ${dayName(weekday(date))}`;

/** `2026-12-19 Sat 09:41` */
export function moment(at: number, zone: string): string {
  const { date, time } = zonedParts(at, zone);
  return `${dated(date)} ${time}`;
}

interface IDay {
  date: string;
  /** Days from today; below 0 it has passed. */
  ahead: number;
  /** As people name it, such as "Tuesday the week after next", in every order that is said. */
  names: string[];
}

/** This week and the two after it, whole. Weeks begin on Monday, as "Thursday next week" is meant in Korean. */
function days(now: number, zone: string, locale: TLocale): IDay[] {
  const { weeks, days: weekdays, forms } = words[locale].calendar;
  const today = zonedParts(now, zone).date;
  const passed = weekday(today) - 1;
  return weeks.flatMap((week, weeksAhead) =>
    weekdays.map((day, at) => {
      const ahead = weeksAhead * WEEK + at - passed;
      return {
        date: addDays(today, ahead),
        ahead,
        names: forms.map((form) => fill(form, { week, day })),
      };
    }),
  );
}

/** One line for each day, under the name they use for it, so that a model looks a date up and never counts. */
export function calendar(now: number, zone: string, locale: TLocale): string[] {
  const { near } = words[locale].calendar;
  return days(now, zone, locale).map(({ date, ahead, names }) => {
    const label = [names[0], near[ahead + 1], ahead < 0 ? 'passed' : ''].filter(Boolean).join(', ');
    return `${label} = ${date}`;
  });
}

const dense = (text: string): string => text.replace(/\s+/gu, '').toLowerCase();

/** The days a text names by their week, with their dates, counted from when it was written. */
export function daysNamedIn(text: string, writtenAt: number, zone: string) {
  const all = LOCALES.flatMap((locale) =>
    days(writtenAt, zone, locale).flatMap(({ date, names }) =>
      names.map((name) => ({ name, date, sought: dense(name) })),
    ),
  );
  let left = dense(text);
  // The longest first: the name of one week can stand inside that of another.
  return all
    .toSorted((one, other) => other.sought.length - one.sought.length)
    .filter(({ sought }) => {
      const isNamed = left.includes(sought);
      left = left.replaceAll(sought, '|');
      return isNamed;
    });
}
