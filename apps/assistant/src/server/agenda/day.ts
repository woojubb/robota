/** The app's own briefing: what today holds, made without a model and therefore always there and true. */
import { fill } from '@robota-sdk/service-kit';

import type { IEntryView } from '../../shared/contract';
import { sayDate, sayTime } from '../messages/times';
import { zonedParts } from '../time/zone';
import { voiceOf, type TListener } from './say';

/** More than this is not read aloud in the morning; the agenda holds the rest. */
const MOST_ENTRIES = 10;
const MOST_OVERDUE = 3;

export interface IDay {
  entries: readonly IEntryView[];
  /** Todos whose day has passed. */
  overdue: readonly IEntryView[];
  /** How much waits for the person's approval. */
  waiting: number;
}

export function sayDay(day: IDay, now: number, listener: TListener): string {
  const voice = voiceOf(listener);
  const { locale, zone } = listener;
  const line = ({ title, at }: IEntryView) =>
    at ? `${sayTime(zonedParts(Date.parse(at), zone).time, locale)} ${title}` : title;
  const list = (found: readonly IEntryView[], most: number) => {
    const rest = found.length - most;
    return [
      ...found.slice(0, most).map(line),
      ...(rest > 0 ? [fill(voice.more, { count: String(rest) })] : []),
    ].map((words) => `- ${words}`);
  };
  const date = sayDate(zonedParts(now, zone).date, locale);
  return [
    fill(day.entries.length > 0 ? voice.day : voice.freeDay, { date }),
    ...list(day.entries, MOST_ENTRIES),
    ...(day.overdue.length > 0 ? [voice.overdue, ...list(day.overdue, MOST_OVERDUE)] : []),
    ...(day.waiting > 0 ? [fill(voice.waiting, { count: String(day.waiting) })] : []),
  ].join('\n');
}
