/** What somebody wants on the agenda, as a page or a model says it: checked, and made whole. */
import { bounded, visible } from '@robota-sdk/service-kit';

import { LIMITS, type IRepeat, type TEntryKind, type TErrorCode } from '../../shared/contract';
import { Refusal } from '../person/feature';
import { isClock, isDate } from '../time/zone';

export const KINDS = ['remind', 'appointment', 'look', 'todo'] as const;
export const EVERY = ['day', 'weekday', 'week', 'month', 'year'] as const;
/** An appointment is mentioned an hour before, unless somebody says otherwise. */
const USUAL_LEAD_MINUTES = 60;
const FIRST_YEAR = 1900;
const LAST_YEAR = 2100;

/** A refusal with a sentence a model can act on. */
export class Unfit extends Refusal {
  constructor(
    code: TErrorCode,
    readonly why: string,
  ) {
    super(code);
  }
}
export function unfit(why: string, code: TErrorCode = 'invalid'): never {
  throw new Unfit(code, why);
}

/** Only what was given. `repeat: null` ends a repeat. */
export interface IGiven {
  kind?: TEntryKind;
  title?: string;
  date?: string;
  time?: string;
  repeat?: IRepeat | null;
  leadMinutes?: number;
}

/** The whole of it. What comes once has the date it comes, what repeats the one it starts on. */
export interface IWish {
  kind: TEntryKind | 'briefing';
  title: string;
  date?: string;
  time?: string;
  repeat?: IRepeat;
  leadMinutes: number;
}

/** Models fill in empty values for what they do not mean. */
const isGiven = (value: unknown) => value !== undefined && value !== null && value !== '';

function readRepeat(value: unknown): IRepeat {
  const { every, days } = (typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const rhythm =
    EVERY.find((one) => one === every) ?? unfit(`every is one of ${EVERY.join(', ')}.`);
  if (!Array.isArray(days) || days.length === 0) return { every: rhythm };
  if (rhythm !== 'week') unfit('days go with every: week only.');
  const right = days.every((day) => Number.isInteger(day) && day >= 1 && day <= 7);
  if (!right) unfit('days are numbers from 1 (Monday) to 7 (Sunday).');
  return { every: rhythm, days: [...new Set(days as number[])].sort((a, b) => a - b) };
}

function readDate(value: unknown): string {
  const year = typeof value === 'string' ? Number(value.slice(0, 4)) : 0;
  if (typeof value !== 'string' || !isDate(value) || year < FIRST_YEAR || year > LAST_YEAR)
    unfit('There is no such date. Give it as YYYY-MM-DD.');
  return value as string;
}

export function given(raw: Readonly<Record<string, unknown>>): IGiven {
  const { kind, title, date, time, repeat, leadMinutes: lead } = raw;
  return {
    ...(isGiven(kind)
      ? { kind: KINDS.find((one) => one === kind) ?? unfit(`kind is one of ${KINDS.join(', ')}.`) }
      : {}),
    ...(isGiven(title)
      ? {
          title:
            bounded(visible(title), LIMITS.titleChars) ??
            unfit(`A title has 1 to ${LIMITS.titleChars} characters.`),
        }
      : {}),
    ...(isGiven(date) ? { date: readDate(date) } : {}),
    ...(isGiven(time)
      ? {
          time:
            typeof time === 'string' && isClock(time)
              ? time
              : unfit('There is no such time. Give it as HH:MM, 24 hours.'),
        }
      : {}),
    ...(repeat === null ? { repeat: null } : isGiven(repeat) ? { repeat: readRepeat(repeat) } : {}),
    ...(isGiven(lead)
      ? {
          leadMinutes:
            typeof lead === 'number' &&
            Number.isInteger(lead) &&
            lead >= 0 &&
            lead <= LIMITS.leadMinutes
              ? lead
              : unfit(`leadMinutes is a whole number from 0 to ${LIMITS.leadMinutes}.`),
        }
      : {}),
  };
}

function todo(title: string, input: IGiven, base: IWish | undefined): IWish {
  if (input.time || input.repeat || input.leadMinutes)
    unfit('A todo has no time and does not repeat. Use remind to speak up at a time.');
  // Named a todo anew, it has the day that is given with it or none.
  const date = input.date ?? (input.kind ? undefined : base?.date);
  return { kind: 'todo', title, leadMinutes: 0, ...(date ? { date } : {}) };
}

function leadOf(kind: IWish['kind'], input: IGiven, base: IWish | undefined): number {
  if (kind !== 'appointment')
    return input.leadMinutes ? unfit('leadMinutes goes with an appointment only.') : 0;
  return (
    input.leadMinutes ?? (base?.kind === 'appointment' ? base.leadMinutes : USUAL_LEAD_MINUTES)
  );
}

/** Every day and on named weekdays it can start today; any other repeat needs the date it counts from. */
const startsAnyDay = (repeat: IRepeat) =>
  repeat.every === 'day' || repeat.every === 'weekday' || Boolean(repeat.days?.length);

/** What is given over what stands, checked as a whole. */
export function wish(
  input: IGiven,
  base: (IWish & { nextDate?: string }) | undefined,
  today: string,
): IWish {
  const kind = input.kind ?? base?.kind ?? unfit(`kind is needed: ${KINDS.join(', ')}.`);
  const title = input.title ?? base?.title ?? unfit('A title is needed.');
  if (kind === 'todo') return todo(title, input, base);
  const repeat = input.repeat === undefined ? base?.repeat : (input.repeat ?? undefined);
  const time =
    input.time ?? base?.time ?? unfit('A time is needed. Ask for it, or make it a todo.');
  const endsRepeat = base?.repeat && !repeat;
  const date =
    input.date ??
    (endsRepeat ? base.nextDate : base?.date) ??
    (repeat && startsAnyDay(repeat) ? today : unfit('A date is needed.'));
  return {
    kind,
    title,
    date,
    time,
    leadMinutes: leadOf(kind, input, base),
    ...(repeat && { repeat }),
  };
}

/** Whether both happen and are spoken of at the same times. */
export function sameTimes(a: IWish, b: IWish): boolean {
  const times = ({ kind, date, time, repeat, leadMinutes }: IWish) =>
    JSON.stringify([kind, date, time, repeat?.every, repeat?.days, leadMinutes]);
  return times(a) === times(b);
}
