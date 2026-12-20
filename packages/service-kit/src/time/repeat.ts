/** On which dates something that repeats falls. Counted in dates, never in hours. */
import { addDays, weekday, zonedParts, zonedTime } from './zone.js';

/** How often something can repeat. `weekday` is Monday to Friday. */
export const REPEAT_EVERY = ['day', 'weekday', 'week', 'month', 'year'] as const;

export interface IRepeat {
  every: (typeof REPEAT_EVERY)[number];
  /** ISO weekdays (Monday is 1), for `week`. */
  days?: number[];
}

/** Something that comes again at a time of day, as the clock of a zone shows it. */
export interface ISchedule {
  repeat: IRepeat;
  /** The date it begins, which is also the day of the week, month or year it keeps: YYYY-MM-DD. */
  start: string;
  /** HH:MM */
  time: string;
  zone: string;
}

const FRIDAY = 5;

/** That day of a month, or its last one where the month is shorter. */
function dayOfMonth(year: number, month: number, day: number): string {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const two = (value: number) => String(value).padStart(2, '0');
  return `${String(year).padStart(4, '0')}-${two(month)}-${two(Math.min(day, last))}`;
}

const numbers = (date: string) => date.split('-').map(Number) as [number, number, number];

function monthly(start: string, from: string): string {
  const [year, month] = numbers(from);
  const day = numbers(start)[2];
  const found = dayOfMonth(year, month, day);
  if (found >= from) return found;
  return month === 12 ? dayOfMonth(year + 1, 1, day) : dayOfMonth(year, month + 1, day);
}

function yearly(start: string, from: string): string {
  const [year] = numbers(from);
  const [, month, day] = numbers(start);
  const found = dayOfMonth(year, month, day);
  return found >= from ? found : dayOfMonth(year + 1, month, day);
}

function onDays(from: string, fits: (day: number) => boolean): string {
  let date = from;
  while (!fits(weekday(date))) date = addDays(date, 1);
  return date;
}

/** The days of the week it falls on; without any, the one it started on. */
export function weekDays(repeat: IRepeat, start: string): readonly number[] {
  return repeat.days?.length ? repeat.days : [weekday(start)];
}

/** Its first date that is not before `earliest`, nor before it starts. */
export function repeatDate(repeat: IRepeat, start: string, earliest: string): string {
  const from = earliest > start ? earliest : start;
  switch (repeat.every) {
    case 'day':
      return from;
    case 'weekday':
      return onDays(from, (day) => day <= FRIDAY);
    case 'week': {
      const days = weekDays(repeat, start);
      return onDays(from, (day) => days.includes(day));
    }
    case 'month':
      return monthly(start, from);
    case 'year':
      return yearly(start, from);
  }
}

/** The first moment after `after` at which it comes. */
export function nextTime({ repeat, start, time, zone }: ISchedule, after: number): number {
  const date = repeatDate(repeat, start, zonedParts(after, zone).date);
  const at = zonedTime(date, time, zone);
  return at > after ? at : zonedTime(repeatDate(repeat, start, addDays(date, 1)), time, zone);
}
