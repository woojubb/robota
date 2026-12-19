/** Dates and times as a run reads them: always with the weekday, in the person's own zone. */
import { addDays, weekday, zonedParts } from '../time/zone';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const WEEKS = ['this week', 'next week', 'the week after next'] as const;
const NEAR = ['today', 'tomorrow', 'the day after tomorrow'] as const;
const CALENDAR_DAYS = 14;

export const dayName = (isoWeekday: number): string => DAYS[isoWeekday - 1] ?? '';

/** `2026-12-19 Sat` */
export const dated = (date: string): string => `${date} ${dayName(weekday(date))}`;

/** `2026-12-19 Sat 09:41` */
export function moment(at: number, zone: string): string {
  const { date, time } = zonedParts(at, zone);
  return `${dated(date)} ${time}`;
}

/**
 * The days ahead, each with what people call it, since a model counts weekdays wrongly. Weeks begin on
 * Monday, as "Thursday next week" is meant in Korean.
 */
export function calendar(now: number, zone: string): string[] {
  const today = zonedParts(now, zone).date;
  const passed = weekday(today) - 1;
  return Array.from({ length: CALENDAR_DAYS }, (_, ahead) =>
    [dated(addDays(today, ahead)), WEEKS[Math.floor((passed + ahead) / 7)], NEAR[ahead]]
      .filter(Boolean)
      .join(', '),
  );
}
