import { fill as fillIn } from '@robota-sdk/service-kit/web';
import { createContext, use, useSyncExternalStore } from 'react';

import type { TLocale } from '../shared/contract';
import type { TFailure } from './api';
import type { CHAT_SECTIONS } from './message-sections';
import type en from './messages/en.json';

type TLeaves<T, TPrefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string
    ? `${TPrefix}${K}`
    : TLeaves<T[K], `${TPrefix}${K}.`>;
}[keyof T & string];

type TMessages = typeof en;
/** Every text, by its path in the message files. */
export type TKey = TLeaves<TMessages>;

type TChatSection = (typeof CHAT_SECTIONS)[number];
/** The texts shared conversation code may use, because every page that shows a conversation has them. */
export type TChatKey = Extract<TKey, `${TChatSection}.${string}`>;

/** A text with a singular and a plural form. */
type TPluralBase<T extends string> = T extends `${infer TBase}.other` ? TBase : never;
type TPluralKey<T extends string> = Extract<TPluralBase<T>, string>;

type TValues = Record<string, string | number>;

export interface IWords<T extends string = TKey> {
  locale: TLocale;
  t(key: T, values?: TValues): string;
  /** The form of a text that fits `count`, which the text can also show as `{count}`. */
  many(key: TPluralKey<T>, count: number, values?: TValues): string;
  number(value: number): string;
  /** A day and time, short: today's shows the time only. */
  when(iso: string): string;
  /** The time at which the day that limits count in starts anew, by the reader's clock. */
  dayClock(): string;
  /** The same with its day, for what was told at `told`: it may stand on the screen for a while. */
  dayStart(told?: number): string;
  /** What went wrong, in a sentence that says what to do. */
  failure(code: TFailure, told?: number): string;
}

const TIME_ZONE_SAFE: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };

interface IClock {
  /** The reader's time zone, unless the browser says it. */
  zone?: string;
  now?: () => number;
}

const DAY_MS = 24 * 60 * 60_000;
/** When the day after this moment starts, for everything that is counted by the day. */
export const nextDay = (moment: number): number => (Math.floor(moment / DAY_MS) + 1) * DAY_MS;

export function createWords<T extends string = TKey>(
  locale: TLocale,
  messages: object,
  { zone, now: clock = Date.now }: IClock = {},
): IWords<T> {
  const numbers = new Intl.NumberFormat(locale);
  const plurals = new Intl.PluralRules(locale);
  const read = (key: string): string | undefined => {
    let node: unknown = messages;
    for (const part of key.split('.')) node = (node as Record<string, unknown> | undefined)?.[part];
    return typeof node === 'string' ? node : undefined;
  };
  const fill = (text: string, values?: TValues) =>
    fillIn(
      text,
      Object.fromEntries(
        Object.entries(values ?? {}).map(([name, value]) => [
          name,
          typeof value === 'number' ? numbers.format(value) : value,
        ]),
      ),
    );
  /** The day of a moment by the reader's clock, or only its year, to compare with that of another. */
  const dateOf = (moment: number, options: Intl.DateTimeFormatOptions = {}) =>
    new Date(moment).toLocaleDateString('en-CA', { ...options, timeZone: zone });
  const clockOf = (start: number) => {
    const show = (options: Intl.DateTimeFormatOptions) =>
      new Date(start).toLocaleTimeString(locale, { ...options, timeZone: zone });
    return /^0+$/u.test(show({ minute: 'numeric' }))
      ? show({ hour: 'numeric' })
      : show(TIME_ZONE_SAFE);
  };
  const dayStart = (told = clock()) => {
    const start = nextDay(told);
    const now = clock();
    // Less than a day ahead, so what is not today is tomorrow; behind, it can be any day.
    const day =
      dateOf(start) === dateOf(now)
        ? 'common.today'
        : start > now
          ? 'common.tomorrow'
          : 'common.onDay';
    return fill(read(day) ?? '{time}', {
      time: clockOf(start),
      day: new Date(start).toLocaleDateString(locale, {
        month: 'short',
        day: 'numeric',
        timeZone: zone,
      }),
    });
  };
  return {
    locale,
    dayClock: () => clockOf(nextDay(clock())),
    dayStart,
    // A page that was open before the service changed can be told a code it does not know.
    failure: (code, told) =>
      fill(read(`errors.${code}`) ?? read('errors.unknown') ?? '', { time: dayStart(told) }),
    t: (key, values) => fill(read(key) ?? key, values),
    many: (key, count, values) => {
      const form = plurals.select(count);
      return fill(read(`${key}.${form}`) ?? read(`${key}.other`) ?? key, { count, ...values });
    },
    number: (value) => numbers.format(value),
    when: (iso) => {
      const moment = Date.parse(iso);
      const now = clock();
      const date = new Date(moment);
      if (dateOf(moment) === dateOf(now))
        return date.toLocaleTimeString(locale, { ...TIME_ZONE_SAFE, timeZone: zone });
      const year = { year: 'numeric' } as const;
      return date.toLocaleDateString(locale, {
        month: 'short',
        day: 'numeric',
        ...(dateOf(moment, year) === dateOf(now, year) ? {} : year),
        ...TIME_ZONE_SAFE,
        timeZone: zone,
      });
    },
  };
}

export const WordsContext = createContext<IWords | undefined>(undefined);

export function useWords(): IWords {
  const words = use(WordsContext);
  if (!words) throw new Error('No words: render inside WordsContext');
  return words;
}

const never = () => () => undefined;
/** `dayClock` for a page that is also drawn where nobody knows the reader's clock: there it is `given`. */
export function useDayClock(given: string): string {
  const { dayClock } = useWords();
  return useSyncExternalStore(never, dayClock, () => given);
}

/** For code the visitor's page shares: only the texts that page loads type-check. */
export function useChatWords(): IWords<TChatKey> {
  return useWords() as IWords<string> as IWords<TChatKey>;
}
