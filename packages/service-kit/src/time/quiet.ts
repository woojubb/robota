/** Hours in which somebody is not to be disturbed. */
import { addDays, zonedParts, zonedTime } from './zone.js';

/** Two times of day, HH:MM, as the person's clock shows them. It may go over midnight; the same time twice is none. */
export interface IQuietWindow {
  from: string;
  to: string;
}

/** When the window ends, if it holds at that moment. */
export function quietUntil(
  { from, to }: IQuietWindow,
  now: number,
  zone: string,
): number | undefined {
  if (from === to) return undefined;
  const { date, time } = zonedParts(now, zone);
  const isWithin = from < to ? time >= from && time < to : time >= from || time < to;
  if (!isWithin) return undefined;
  const isOverMidnight = from > to && time >= from;
  const end = zonedTime(isOverMidnight ? addDays(date, 1) : date, to, zone);
  // An hour that comes twice may show a time within the window when it is over.
  return end > now ? end : undefined;
}
