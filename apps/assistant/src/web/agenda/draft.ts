/** What stands in the form of an entry: from an entry, to what the server is told, and what is missing. */
import { LIMITS } from '../../shared/contract';
import type { IEntryInput, IEntryView, IRepeat, TEntryKind } from '../../shared/contract';
import type { TProblem } from '../actions/attempt';
import { nextMoment } from './groups';
import { wallOf, type IWall } from './times';

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
/** How long before an appointment it is said when nobody chose. */
const USUAL_LEAD = 60;
/** What the server falls back to when the chosen time to say it has passed. */
const SHORT_LEAD = 10;
const DAY_MINUTES = 1_440;
const DAYS_A_WEEK = 7;
const FRIDAY = 5;

export type TEvery = 'once' | IRepeat['every'];
export interface IDraft extends IWall {
  kind: TEntryKind;
  title: string;
  every: TEvery;
  days: number[];
  lead: number;
}
export type TField = 'title' | 'date' | 'time' | 'repeat' | 'days' | 'form';
export type TEntryWords = 'title' | 'date' | 'time' | 'days' | 'pastDate' | 'pastTime';

export const weekdayOf = (date: string): number => new Date(`${date}T00:00:00Z`).getUTCDay() || 7;

/** The next full hour: near enough to be meant, far enough to be kept. */
function nextHour(now: number, zone: string): IWall {
  const wall = wallOf(now + HOUR_MS, zone);
  return { ...wall, time: `${wall.time.slice(0, 2)}:00` };
}

export function draftOf(
  entry: IEntryView | Partial<IEntryInput>,
  now: number,
  zone: string,
): IDraft {
  const next = 'id' in entry ? nextMoment(entry, now) : undefined;
  const usual = nextHour(now, zone);
  // A repeating entry is shown on its next day, not on the one it began.
  const wall = entry.repeat && next ? wallOf(next, zone) : undefined;
  const date = wall?.date ?? entry.date ?? (entry.kind === 'todo' ? '' : usual.date);
  return {
    kind: entry.kind === undefined || entry.kind === 'briefing' ? 'remind' : entry.kind,
    title: entry.title ?? '',
    date,
    time: entry.time ?? wall?.time ?? usual.time,
    every: entry.repeat?.every ?? 'once',
    days: entry.repeat?.days ?? [weekdayOf(date || usual.date)],
    lead: entry.leadMinutes ?? USUAL_LEAD,
  };
}

/** Another kind. A task needs no day, everything else does. */
export const turnedInto = (draft: IDraft, kind: TEntryKind, dated: IDraft): Partial<IDraft> => ({
  kind,
  date: kind === 'todo' && draft.kind !== 'todo' ? '' : draft.date || dated.date,
});

/** Another date; the one weekday it repeats on moves along. */
export function movedTo(draft: IDraft, date: string): Partial<IDraft> {
  const follows = draft.days.length === 1 && draft.days[0] === weekdayOf(draft.date);
  return { date, ...(follows && date ? { days: [weekdayOf(date)] } : {}) };
}

export function inputOf(draft: IDraft): IEntryInput {
  const title = draft.title.trim();
  if (draft.kind === 'todo')
    return { kind: 'todo', title, ...(draft.date ? { date: draft.date } : {}) };
  const { every } = draft;
  return {
    kind: draft.kind,
    title,
    date: draft.date,
    time: draft.time,
    repeat: every === 'once' ? null : { every, ...(every === 'week' ? { days: draft.days } : {}) },
    ...(draft.kind === 'appointment' ? { leadMinutes: draft.lead } : {}),
  };
}

/** Only what is different, so that a change of the title does not move a time that has passed. */
export function changeOf(before: IDraft, after: IDraft): Partial<IEntryInput> {
  const [old, now] = [inputOf(before), inputOf(after)];
  const { title, ...task } = now;
  // Named a task anew, it has the day that comes with it or none.
  if (now.kind === 'todo' && (old.kind !== 'todo' || old.date !== now.date))
    return { ...task, ...(title === old.title ? {} : { title }) };
  return Object.fromEntries(
    Object.entries(now).filter(
      ([key, value]) => JSON.stringify(old[key as keyof IEntryInput]) !== JSON.stringify(value),
    ),
  );
}

/** What keeps it from being saved: the field, and the words that say what to do there. */
export function missing(draft: IDraft): { field: TField; words: TEntryWords } | undefined {
  if (!draft.title.trim()) return { field: 'title', words: 'title' };
  if (draft.kind === 'todo') return undefined;
  if (!draft.date) return { field: 'date', words: 'date' };
  if (!draft.time) return { field: 'time', words: 'time' };
  if (draft.every === 'week' && draft.days.length === 0) return { field: 'days', words: 'days' };
  return undefined;
}

/** A time that has passed is wrong at the day, or at the hour when the day is still today. */
export const passed = (draft: IDraft, now: number, zone: string) =>
  draft.date < wallOf(now, zone).date
    ? ({ field: 'date', words: 'pastDate' } as const)
    : ({ field: 'time', words: 'pastTime' } as const);

export const isPast = (draft: IDraft, now: number, zone: string): boolean => {
  const wall = wallOf(now, zone);
  if (draft.kind === 'todo') return draft.date !== '' && draft.date < wall.date;
  return `${draft.date}T${draft.time}` < `${wall.date}T${wall.time}`;
};

/** Which of the two amounts an agenda can have too many of. */
export const tooManyLooks = (draft: IDraft, entries: readonly IEntryView[]): boolean =>
  draft.kind === 'look' &&
  draft.every !== 'once' &&
  entries.filter(({ kind, state, repeat }) => kind === 'look' && state === 'open' && repeat)
    .length >= LIMITS.repeatingLooks;

function earlier(wall: IWall, minutes: number): IWall {
  const at = new Date(Date.parse(`${wall.date}T${wall.time}:00Z`) - minutes * MINUTE_MS);
  return { date: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 16) };
}

/** The first time it happens from now on, as far as a week tells. */
function firstTime(draft: IDraft, ahead: (wall: IWall) => boolean): IWall | undefined {
  const { every, time } = draft;
  const falls = ({ date }: IWall): boolean => {
    if (every === 'weekday') return weekdayOf(date) <= FRIDAY;
    return every !== 'week' || draft.days.includes(weekdayOf(date));
  };
  const days = ['day', 'weekday', 'week'].includes(every) ? DAYS_A_WEEK : 0;
  for (let n = 0; n <= days; n += 1) {
    const wall = earlier({ date: draft.date, time }, -n * DAY_MINUTES);
    if (falls(wall) && ahead(wall)) return wall;
  }
  return undefined;
}

/** When it will be said. An appointment that is too near is said shortly before, or not at all. */
export function speaks(
  draft: IDraft,
  now: number,
  zone: string,
): IWall | 'shortly' | 'never' | undefined {
  if (draft.kind === 'todo' || !draft.date || !draft.time) return undefined;
  const here = wallOf(now, zone);
  const ahead = (wall: IWall) => `${wall.date}T${wall.time}` > `${here.date}T${here.time}`;
  const first = firstTime(draft, ahead);
  if (!first || draft.kind !== 'appointment') return first;
  const chosen = earlier(first, draft.lead);
  if (ahead(chosen)) return chosen;
  return ahead(earlier(first, SHORT_LEAD)) ? 'shortly' : 'never';
}

/** The message words for a refusal of the server, and the field it belongs to. */
export function refused(
  code: TProblem,
  draft: IDraft,
  { now, zone, entries }: { now: number; zone: string; entries: readonly IEntryView[] },
): { field: TField; words?: TEntryWords | 'full' | 'fullLooks' } {
  if (code === 'past') return passed(draft, now, zone);
  if (code === 'full')
    return tooManyLooks(draft, entries)
      ? { field: 'repeat', words: 'fullLooks' }
      : { field: 'form', words: 'full' };
  return { field: 'form' };
}
