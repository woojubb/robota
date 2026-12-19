/**
 * The words of a reminder, made of the title and the time alone. A title stands before a comma, after a
 * colon or at the end, never before a particle, which in Korean would depend on how the title ends.
 */
import { fill } from '@robota-sdk/service-kit';

import { LIMITS, type IProfile, type TLocale } from '../../shared/contract';
import { times, voices, type TVoice } from '../messages/reminders';
import { addDays, zonedParts } from '../time/zone';

const MINUTE_MS = 60_000;
const HOUR_MINUTES = 60;
/** From then on the words say that they come late. */
export const LATE_MS = 30 * MINUTE_MS;
/** Up to here a time ahead is named by how long it takes. */
const SPAN_MINUTES = 6 * HOUR_MINUTES;

/** Whom it is said to. */
export type TListener = Pick<IProfile, 'locale' | 'zone' | 'speech'>;

export function voiceOf({ locale, speech }: TListener): TVoice {
  return voices[locale][speech];
}

export const titleOfBriefing = (locale: TLocale): string => times[locale].briefing;

/** The hour as people say it, with the minutes only when there are any. */
export function sayTime(time: string, locale: TLocale): string {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  const part = hour === 0 ? 'midnight' : hour < 12 ? 'morning' : hour === 12 ? 'noon' : 'afternoon';
  return fill(times[locale].clock[minute === 0 ? 'whole' : 'split'][part], {
    hour: String(hour % 12 || 12),
    minute: String(minute),
    padded: String(minute).padStart(2, '0'),
  });
}

export function sayDate(date: string, locale: TLocale): string {
  return new Intl.DateTimeFormat(locale === 'ko' ? 'ko-KR' : 'en-US', {
    timeZone: 'UTC',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(new Date(`${date}T00:00:00Z`));
}

function sayWhen(at: number, now: number, { locale, zone }: TListener): string {
  const { date, time } = zonedParts(at, zone);
  const today = zonedParts(now, zone).date;
  const words = times[locale].when;
  const day =
    date === today
      ? words.today
      : date === addDays(today, 1)
        ? words.tomorrow
        : date === addDays(today, -1)
          ? words.yesterday
          : words.other;
  return fill(day, { time: sayTime(time, locale), date: sayDate(date, locale) });
}

function saySpan(minutes: number, locale: TLocale): string {
  const words = times[locale].span;
  const hours = Math.floor(minutes / HOUR_MINUTES);
  const rest = minutes % HOUR_MINUTES;
  if (minutes === 1) return words.minute;
  if (hours > 0 && rest === 0) return words.hours[hours - 1] ?? '';
  return fill(hours > 0 ? words.mixed : words.minutes, {
    hours: String(hours),
    minutes: String(rest),
  });
}

/** A title inside a sentence: without the mark it may end with. */
const inSentence = (title: string) => title.replace(/[\s.,!?;:\u2026]+$/u, '') || title;

export interface IReminder {
  title: string;
  /** When it was to be said, and what it speaks of: the same, or an appointment a while later. */
  dueAt: number;
  eventAt: number;
  /** It was put off until `dueAt`. */
  again: boolean;
}

export function sayReminder(reminder: IReminder, now: number, listener: TListener): string {
  const { dueAt, eventAt, again } = reminder;
  const voice = voiceOf(listener);
  const title = inSentence(reminder.title);
  const time = (at: number) => sayTime(zonedParts(at, listener.zone).time, listener.locale);
  const isLate = now - dueAt > LATE_MS;
  const late = (words: string) => (isLate ? `${voice.sorry} ${words}` : words);

  const minutes = Math.round((eventAt - now) / MINUTE_MS);
  if (eventAt > dueAt && minutes > 0)
    return late(
      minutes <= SPAN_MINUTES
        ? fill(voice.soon, {
            title,
            span: saySpan(minutes, listener.locale),
            time: time(eventAt),
          })
        : fill(voice.ahead, { title, when: sayWhen(eventAt, now, listener) }),
    );
  if (!isLate)
    return again ? fill(voice.again, { title }) : fill(voice.due, { title, time: time(eventAt) });
  const was = eventAt > dueAt ? voice.wasAt : voice.wasDue;
  return late(fill(was, { title, when: sayWhen(eventAt, now, listener) }));
}

export function sayNotLooked(title: string, listener: TListener): string {
  return fill(voiceOf(listener).notLooked, { title: inSentence(title) });
}

/** Briefings stop for somebody who does not come, and say so once. */
export function sayPaused(listener: TListener): string {
  return fill(voiceOf(listener).paused, { days: String(LIMITS.awayDays) });
}
