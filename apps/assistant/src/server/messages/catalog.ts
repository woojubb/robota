import type { TLocale, TSpeech } from '../../shared/contract';

/** The words of one section in both languages; the Korean file says which words there are. */
export type TWords<T> = Readonly<Record<TLocale, T>>;

/** What the assistant says itself, in the way the person wants to be spoken to. */
export type TVoices<T> = TWords<Readonly<Record<TSpeech, T>>>;
/** Korean has two ways of speaking, English one. */
export const voicesOf = <T>(korean: Readonly<Record<TSpeech, T>>, english: T): TVoices<T> => ({
  ko: korean,
  en: { polite: english, casual: english },
});
