/**
 * Dates and moments in plain English for a model, so that it repeats the weekday instead of guessing it. What
 * a person reads is said by the service, in their language.
 */
import { weekday, zonedParts } from './zone.js';

export const WEEKDAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/** `Sunday 20 December 2026` */
export function namedDate(date: string): string {
  const [year, month = 1, day] = date.split('-').map(Number);
  return `${WEEKDAYS[weekday(date) - 1]} ${day} ${MONTHS[month - 1]} ${year}`;
}

/** `Sunday 20 December 2026, 09:00 (Asia/Seoul)` */
export function namedMoment(at: number, zone: string): string {
  const { date, time } = zonedParts(at, zone);
  return `${namedDate(date)}, ${time} (${zone})`;
}
