/** Between the wall clock of a person and the moment it means. Dates are YYYY-MM-DD, times HH:MM. */

import { validTimeZone } from '../text.js';

const DAY_MS = 86_400_000;
const formats = new Map<string, Intl.DateTimeFormat>();

function format(zone: string): Intl.DateTimeFormat {
  let found = formats.get(zone);
  if (!found) {
    found = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formats.set(zone, found);
  }
  return found;
}

export function zonedParts(at: number, zone: string): { date: string; time: string } {
  const part = Object.fromEntries(
    format(zone)
      .formatToParts(at)
      .map(({ type, value }) => [type, value]),
  );
  return {
    date: `${part['year']}-${part['month']}-${part['day']}`,
    time: `${part['hour']}:${part['minute']}`,
  };
}

/** The zone of the machine this runs on, or its current offset when it has no usable name. */
export function machineZone(): string {
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  if (validTimeZone(timeZone)) return timeZone;
  const east = -new Date().getTimezoneOffset();
  if (east === 0) return 'UTC';
  if (east % 60 === 0) {
    const name = `Etc/GMT${east > 0 ? '-' : '+'}${Math.abs(east / 60)}`;
    if (validTimeZone(name)) return name;
  }
  const hours = String(Math.floor(Math.abs(east) / 60)).padStart(2, '0');
  const minutes = String(Math.abs(east) % 60).padStart(2, '0');
  const fixed = `${east > 0 ? '+' : '-'}${hours}:${minutes}`;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: fixed });
    return fixed;
  } catch {
    return 'UTC';
  }
}

/** How far the zone's wall clock is ahead of UTC at a moment, in milliseconds. */
function offset(at: number, zone: string): number {
  const { date, time } = zonedParts(at, zone);
  return Date.parse(`${date}T${time}:00Z`) - Math.floor(at / 60_000) * 60_000;
}

/**
 * The moment a wall clock shows this. An hour that happens twice means the first time; in an hour that is
 * skipped, the moment as far after the gap as the time is into it.
 */
export function zonedTime(date: string, time: string, zone: string): number {
  const wall = Date.parse(`${date}T${time}:00Z`);
  const before = offset(wall - DAY_MS, zone);
  const after = offset(wall + DAY_MS, zone);
  const fitting = [wall - before, wall - after].filter((at) => wall - at === offset(at, zone));
  return fitting.length > 0 ? Math.min(...fitting) : wall - before;
}

export function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const at = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(value);
}

export function isClock(value: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value);
}

/** Adds days to a date, never hours: days are not all as long. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Monday is 1. */
export function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
}
