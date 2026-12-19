/** How the conversation stands along the line of time. */
import type { IItem, TLocale } from '../../shared/contract';
import type { IUnsent } from '../app/outbox';
import { clock, dateOf, daysUntil } from '../app/times';

const DAY_MS = 86_400_000;
const DAYS_BY_NAME = 7;

export interface ILine {
  key: string;
  time: string;
  /** The same minute as the line above. */
  again: boolean;
  item?: IItem;
  unsent?: IUnsent;
}
export interface IDay {
  date: string;
  lines: ILine[];
}

/** Grouped by the person's own days; what is not sent yet stands at the end. */
export function daysOf(
  items: readonly IItem[],
  unsent: readonly IUnsent[],
  zone: string,
): readonly IDay[] {
  const days: IDay[] = [];
  const add = (key: string, at: string, what: Pick<ILine, 'item' | 'unsent'>) => {
    const date = dateOf(at, zone);
    let day = days.at(-1);
    if (day?.date !== date) days.push((day = { date, lines: [] }));
    const time = clock(at, zone);
    day.lines.push({ key, time, again: day.lines.at(-1)?.time === time, ...what });
  };
  for (const item of items) add(item.id, item.at, { item });
  for (const one of unsent) add(one.id, one.at, { unsent: one });
  return days;
}

export function asksPerson({ cards = [] }: IItem): boolean {
  return cards.some((card) => {
    if (card.kind === 'action') return card.action.state === 'waiting';
    return card.kind === 'entry' && (card.answers?.length ?? 0) > 0;
  });
}

/** `tomorrow 9:00`, `Thursday 19:00`, `December 31 10:00`. */
export function whenWords(
  at: string,
  now: number,
  zone: string,
  locale: TLocale,
  words: { today: string; tomorrow: string },
): string {
  const days = daysUntil(dateOf(at, zone), now, zone);
  const named = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { timeZone: zone, ...options }).format(new Date(at));
  let day: string;
  if (days === 0) day = words.today;
  else if (days === 1) day = words.tomorrow;
  else if (days > 1 && days < DAYS_BY_NAME) day = named({ weekday: 'long' });
  else day = named({ month: 'long', day: 'numeric' });
  return `${day} ${clock(at, zone)}`;
}

/** The amounts of a day are counted from midnight to midnight of UTC. */
export const nextDay = (now: number): string =>
  new Date((Math.floor(now / DAY_MS) + 1) * DAY_MS).toISOString();
export const isToday = (at: string, now: number): boolean =>
  Math.floor(Date.parse(at) / DAY_MS) === Math.floor(now / DAY_MS);
