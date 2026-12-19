export interface IRepeat {
  every: 'day' | 'weekday' | 'week' | 'month' | 'year';
  /** ISO weekdays (Monday is 1), for `week`. */
  days?: number[];
}

/**
 * `remind`: say it at that time. `appointment`: something happens at that time, said `leadMinutes` before.
 * `look`: look it up and tell by that time. `todo`: no time.
 */
export type TEntryKind = 'remind' | 'appointment' | 'look' | 'todo';

export interface IEntryInput {
  kind: TEntryKind;
  title: string;
  /** Wall clock of the person: YYYY-MM-DD and HH:MM. */
  date?: string;
  time?: string;
  repeat?: IRepeat | null;
  leadMinutes?: number;
}

export interface IEntryView {
  id: string;
  kind: TEntryKind | 'briefing';
  title: string;
  date?: string;
  time?: string;
  repeat?: IRepeat;
  leadMinutes?: number;
  state: 'open' | 'done' | 'gone';
  /** The next time it happens, and the next time the assistant speaks of it. */
  at?: string;
  speaksAt?: string;
  updatedAt: string;
}

/** What the person answers to a reminder: done, again in an hour, again tomorrow at the same time. */
export type TReminderAnswer = 'done' | 'hour' | 'tomorrow';
