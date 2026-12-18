import { createContext, use } from 'react';

import type { TLocale } from '../shared/contract';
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
}

const TIME_ZONE_SAFE: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };

export function createWords<T extends string = TKey>(locale: TLocale, messages: object): IWords<T> {
  const numbers = new Intl.NumberFormat(locale);
  const plurals = new Intl.PluralRules(locale);
  const read = (key: string): string | undefined => {
    let node: unknown = messages;
    for (const part of key.split('.')) node = (node as Record<string, unknown> | undefined)?.[part];
    return typeof node === 'string' ? node : undefined;
  };
  const fill = (text: string, values?: TValues) =>
    text.replace(/\{(\w+)\}/gu, (whole, name: string) => {
      const value = values?.[name];
      if (value === undefined) return whole;
      return typeof value === 'number' ? numbers.format(value) : value;
    });
  return {
    locale,
    t: (key, values) => fill(read(key) ?? key, values),
    many: (key, count, values) => {
      const form = plurals.select(count);
      return fill(read(`${key}.${form}`) ?? read(`${key}.other`) ?? key, { count, ...values });
    },
    number: (value) => numbers.format(value),
    when: (iso) => {
      const date = new Date(iso);
      const now = new Date();
      if (date.toDateString() === now.toDateString())
        return date.toLocaleTimeString(locale, TIME_ZONE_SAFE);
      return date.toLocaleDateString(locale, {
        month: 'short',
        day: 'numeric',
        ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
        ...TIME_ZONE_SAFE,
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

/** For code the visitor's page shares: only the texts that page loads type-check. */
export function useChatWords(): IWords<TChatKey> {
  return useWords() as IWords<string> as IWords<TChatKey>;
}
