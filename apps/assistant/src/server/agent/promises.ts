/**
 * What an answer says it did or will do, by the word lists of the message files.
 * In Korean the ending itself tells a promise from a question; in English the subject before the verb does.
 *
 * In each list: `always` means later by itself; `tell` only with a word of `later`, since "I will tell
 * you" often means now; with a word of `open` it is an offer that still waits for the person, and with
 * one of `never` it speaks of something else. `#` stands for a number.
 */
import { LOCALES } from '../../shared/contract';
import { words } from '../messages/agent';

type TWordLists = (typeof words)['ko'];

const SENTENCE_END = /(?<=[.!?\u2026])\s+|\n+/u;
const HANGUL = /\p{Script=Hangul}/u;
/** Spaces in Korean are a matter of taste, so they are compared without. */
const dense = (text: string): string => text.replace(/\s+/gu, '');
const normal = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[\u2018\u2019]/gu, "'")
    .replace(/\d+/gu, '#');

function holds(sentence: string, word: string): boolean {
  if (HANGUL.test(word)) return dense(sentence).includes(dense(word));
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(`(?<![a-z'])${escaped}(?![a-z])`, 'u').test(sentence);
}

type TAny = (list: readonly string[]) => boolean;

const willTell = (any: TAny, { promises: lists }: TWordLists): boolean =>
  any(lists.always) || (any(lists.tell) && any(lists.later));

/** Whether a sentence of the text is one, in any language of ours. */
function isSaid(text: string, isOne: (any: TAny, lists: TWordLists) => boolean): boolean {
  const sentences = normal(text).split(SENTENCE_END);
  return sentences.some((sentence) =>
    LOCALES.some((locale) => {
      const any: TAny = (list) => list.some((word) => holds(sentence, word));
      return !any(words[locale].promises.open) && isOne(any, words[locale]);
    }),
  );
}

/** Whether the words promise to speak up later, of which the agenda should know. */
export const promises = (text: string): boolean =>
  isSaid(text, (any, lists) => !any(lists.promises.never) && willTell(any, lists));

/**
 * Whether the words say that something was kept, changed, removed or drafted just now, or will be told:
 * all of it things only a tool does. What was done earlier is none.
 */
export const claims = (text: string): boolean =>
  isSaid(
    text,
    (any, lists) => !any(lists.claims.never) && (any(lists.claims.did) || willTell(any, lists)),
  );
