/**
 * Whether an answer promises to speak up later, by the word lists of the message files. In Korean the ending
 * itself tells a promise from a question; in English the subject before the verb does.
 *
 * In each list: `always` means later by itself; `tell` only with a word of `later`, since "I will tell
 * you" often means now; with a word of `open` it is an offer that still waits for the person, and with
 * one of `never` it speaks of something else. `#` stands for a number.
 */
import { LOCALES, type TLocale } from '../../shared/contract';
import { words } from '../messages/agent';
import { holds, normal, SENTENCE_END } from './sentences';

/** A sentence as `normal` gives it. */
export function willTell(sentence: string, locale: TLocale): boolean {
  const { always, tell, later } = words[locale].promises;
  const any = (list: readonly string[]) => list.some((word) => holds(sentence, word));
  return any(always) || (any(tell) && any(later));
}

export function promises(text: string): boolean {
  return normal(text)
    .split(SENTENCE_END)
    .some((sentence) =>
      LOCALES.some((locale) => {
        const { open, never } = words[locale].promises;
        const isOther = [...open, ...never].some((word) => holds(sentence, word));
        return !isOther && willTell(sentence, locale);
      }),
    );
}
