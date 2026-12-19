/** Entries as the pages and the other parts see them. */
import type { IEntryView, IRepeat } from '../../shared/contract';
import { weekDays } from '../time/repeat';
import { zonedParts } from '../time/zone';
import type { IEntry } from './entries';
import type { IWish } from './wish';

const iso = (at: number) => new Date(at).toISOString();

/** A weekly repeat always names its days. */
function repeatOf(entry: IEntry): IRepeat | undefined {
  if (!entry.repeat) return undefined;
  return entry.repeat.every === 'week' && entry.date
    ? { every: 'week', days: [...weekDays(entry.repeat, entry.date)] }
    : entry.repeat;
}

/** Its wall clock for the person: of what comes once, where the moment stands on their clock now. */
function wallOf(entry: IEntry, zone: string): { date?: string; time?: string } {
  if (entry.repeat || entry.happensAt === null)
    return {
      ...(entry.date === null ? {} : { date: entry.date }),
      ...(entry.time === null ? {} : { time: entry.time }),
    };
  return zonedParts(entry.happensAt, zone);
}

export function viewOf(entry: IEntry, zone: string): IEntryView {
  const repeat = repeatOf(entry);
  const speaksAt =
    entry.state === 'open'
      ? Math.min(entry.speaksAt ?? Infinity, entry.againAt ?? Infinity)
      : Infinity;
  return {
    id: entry.id,
    kind: entry.kind,
    title: entry.title,
    ...wallOf(entry, zone),
    ...(repeat ? { repeat } : {}),
    ...(entry.kind === 'appointment' ? { leadMinutes: entry.leadMinutes } : {}),
    state: entry.state,
    ...(entry.happensAt === null ? {} : { at: iso(entry.happensAt) }),
    ...(speaksAt === Infinity ? {} : { speaksAt: iso(speaksAt) }),
    updatedAt: iso(entry.updatedAt),
  };
}

/** What an entry is now, as the ground a change is laid on. */
export function wishOf(entry: IEntry, zone: string): IWish & { nextDate?: string } {
  return {
    kind: entry.kind,
    title: entry.title,
    ...wallOf(entry, zone),
    ...(entry.repeat ? { repeat: entry.repeat } : {}),
    leadMinutes: entry.leadMinutes,
    ...(entry.happensAt === null ? {} : { nextDate: zonedParts(entry.happensAt, zone).date }),
  };
}
