/** The entries in the order in which a person meets them: what was left, then day by day, then no date. */
import type { IEntryView } from '../../shared/contract';
import { wallOf, type IWall } from './times';

const DAY_MS = 86_400_000;

export interface IPlaced {
  entry: IEntryView;
  /** Keep the exact instant even when two occurrences share a wall clock time. */
  at?: string;
  /** When the assistant comes to it next; none for a task without a date. */
  wall?: IWall;
}
export type TGroup =
  | { kind: 'left'; entries: IPlaced[] }
  | { kind: 'day'; date: string; entries: IPlaced[] }
  | { kind: 'undated'; entries: IPlaced[] };

const ahead = (at: string | undefined, now: number): at is string =>
  at !== undefined && Date.parse(at) >= now;

/** The next moment of an entry: its own, or the one it was put off to. */
export function nextMoment(entry: IEntryView, now: number): string | undefined {
  return [entry.at, entry.speaksAt].find((at) => ahead(at, now));
}

function place(entry: IEntryView, now: number, zone: string): IPlaced {
  const at = nextMoment(entry, now) ?? entry.at;
  if (at) return { entry, at, wall: wallOf(at, zone) };
  return entry.date ? { entry, wall: { date: entry.date, time: entry.time ?? '' } } : { entry };
}

const sortKey = ({ wall }: IPlaced) => (wall ? `${wall.date}T${wall.time}` : '');

/** Its time has passed; a task for a day is left only once the day is over. */
const isPast = ({ date, time }: IWall, here: IWall): boolean =>
  time ? `${date}T${time}` < `${here.date}T${here.time}` : date < here.date;

export function groupOpen(entries: readonly IEntryView[], now: number, zone: string): TGroup[] {
  const left: IPlaced[] = [];
  const undated: IPlaced[] = [];
  const days = new Map<string, IPlaced[]>();
  const here = wallOf(now, zone);
  const placed = entries
    .filter(({ state }) => state === 'open')
    .map((entry) => place(entry, now, zone))
    .sort((one, other) => sortKey(one).localeCompare(sortKey(other)));
  for (const one of placed) {
    if (!one.wall) undated.push(one);
    else if (!nextMoment(one.entry, now) && isPast(one.wall, here)) left.push(one);
    else days.set(one.wall.date, [...(days.get(one.wall.date) ?? []), one]);
  }
  return [
    ...(left.length > 0 ? [{ kind: 'left', entries: left } as const] : []),
    ...[...days].map(([date, group]) => ({ kind: 'day', date, entries: group }) as const),
    ...(undated.length > 0 ? [{ kind: 'undated', entries: undated } as const] : []),
  ];
}

/** What was finished or deleted within a day can be taken back, the latest first. */
export const canReopen = (entry: IEntryView, now: number): boolean =>
  entry.state !== 'open' && now - Date.parse(entry.updatedAt) < DAY_MS;

export const endedLately = (entries: readonly IEntryView[], now: number): IEntryView[] =>
  entries
    .filter((entry) => canReopen(entry, now))
    .sort((one, other) => Date.parse(other.updatedAt) - Date.parse(one.updatedAt));
