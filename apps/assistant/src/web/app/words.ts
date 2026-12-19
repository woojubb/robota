/** The words of a screen in the language of the page. Each screen keeps its own message files. */
import { createContext, useContext } from 'react';

import type { TLocale } from '../../shared/contract';

export const LocaleContext = createContext<TLocale>('ko');
export const useLocale = (): TLocale => useContext(LocaleContext);

export type TWords<T> = Readonly<Record<TLocale, T>>;
export function useWords<T>(words: TWords<T>): T {
  return words[useLocale()];
}

/** Fills `{name}` placeholders. */
export function fill(text: string, values: Readonly<Record<string, string | number>>): string {
  return text.replace(/\{(\w+)\}/gu, (whole, name: string) => String(values[name] ?? whole));
}
