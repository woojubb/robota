/** When an entry happens, when it is spoken of, and when what it says is prepared. Writes nothing. */
import { nextTime, zonedTime } from '@robota-sdk/service-kit';

import type { IEntry } from './entries';
import { unfit, type IWish } from './wish';

const MINUTE_MS = 60_000;
/** How long before an appointment it is mentioned when its own time to speak has passed. */
const SHORT_LEAD_MINUTES = 10;
/**
 * How long before its time something begins to be prepared, and over how long that is spread, so that not all
 * runs start at once. Looks of one person are made one after another, and several may be due together.
 */
const PREPARE_AHEAD_MS = { look: 20 * MINUTE_MS, briefing: 10 * MINUTE_MS } as const;
const SPREAD_MS = 15 * MINUTE_MS;

export type TMoments = Pick<IEntry, 'happensAt' | 'speaksAt' | 'speaksOf'>;
type TRhythm = Pick<IEntry, 'repeat' | 'date' | 'time' | 'leadMinutes'>;
const SILENT = { speaksAt: null, speaksOf: null } as const;

/** Always the same part of the spread for the same id. */
function spreadOf(id: string): number {
  let digest = 0;
  for (const char of id) digest = (digest * 31 + (char.codePointAt(0) ?? 0)) % 1_000_003;
  return digest % SPREAD_MS;
}

/** The moment it comes after `after`; `undefined` for what comes once. */
export function eventAfter(
  entry: Omit<TRhythm, 'leadMinutes'>,
  after: number,
  zone: string,
): number | undefined {
  return entry.repeat && entry.date && entry.time
    ? nextTime({ repeat: entry.repeat, start: entry.date, time: entry.time, zone }, after)
    : undefined;
}

/** To speak of this event: in time, or shortly before it when its own time has passed. */
function speakingOf(event: number, leadMinutes: number, now: number) {
  const inTime = event - leadMinutes * MINUTE_MS;
  if (inTime > now) return { speaksAt: inTime, speaksOf: event };
  const shortly = event - SHORT_LEAD_MINUTES * MINUTE_MS;
  return leadMinutes > SHORT_LEAD_MINUTES && shortly > now
    ? { speaksAt: shortly, speaksOf: event }
    : undefined;
}

/** The next time it speaks of an event after `after`, in time. */
function speakingAfter(entry: TRhythm, after: number, now: number, zone: string) {
  const lead = entry.leadMinutes * MINUTE_MS;
  let event = eventAfter(entry, after, zone);
  while (event !== undefined && event - lead <= now) event = eventAfter(entry, event, zone);
  return event === undefined ? SILENT : { speaksAt: event - lead, speaksOf: event };
}

/** What is wished, in moments. Refuses what has passed. */
export function planned(wish: IWish, now: number, zone: string): TMoments {
  const { date, time } = wish;
  if (wish.kind === 'todo' || !date || !time) return { happensAt: null, ...SILENT };
  const rhythm = { repeat: wish.repeat ?? null, date, time, leadMinutes: wish.leadMinutes };
  const event = eventAfter(rhythm, now, zone) ?? zonedTime(date, time, zone);
  if (event <= now) unfit('That time has passed.', 'past');
  return {
    happensAt: event,
    ...(speakingOf(event, wish.leadMinutes, now) ?? speakingAfter(rhythm, event, now, zone)),
  };
}

/** The moments of an entry that is taken up again as it stands; nothing is refused. */
export function resumed(entry: IEntry, now: number, zone: string): TMoments {
  const event = entry.repeat ? eventAfter(entry, now, zone) : entry.happensAt;
  if (event === undefined || event === null || event <= now)
    return { happensAt: event ?? null, ...SILENT };
  return {
    happensAt: event,
    ...(speakingOf(event, entry.leadMinutes, now) ?? speakingAfter(entry, event, now, zone)),
  };
}

/** The latest of the times to speak that have come; the earlier ones are not told any more. */
export function newestDue(entry: IEntry, now: number, zone: string): { at: number; of: number } {
  const lead = entry.leadMinutes * MINUTE_MS;
  let found = { at: entry.speaksAt ?? now, of: entry.speaksOf ?? now };
  for (;;) {
    const event = eventAfter(entry, found.of, zone);
    if (event === undefined || event - lead > now) return found;
    found = { at: event - lead, of: event };
  }
}

/** The moments once it spoke of `of`. */
export function following(entry: IEntry, of: number, now: number, zone: string): TMoments {
  if (!entry.repeat) return { happensAt: entry.happensAt, ...SILENT };
  return {
    happensAt: eventAfter(entry, now, zone) ?? null,
    ...speakingAfter(entry, of, now, zone),
  };
}

export function prepareAt(
  entry: Pick<IEntry, 'id' | 'kind' | 'speaksAt'>,
  now: number,
): number | null {
  if ((entry.kind !== 'look' && entry.kind !== 'briefing') || entry.speaksAt === null) return null;
  return Math.max(now, entry.speaksAt - PREPARE_AHEAD_MS[entry.kind] - spreadOf(entry.id));
}
