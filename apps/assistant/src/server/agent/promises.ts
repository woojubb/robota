/**
 * Whether an answer says that the assistant will speak up later, by the word lists of the message files.
 * In Korean the ending itself tells a promise from a question; in English the subject before the verb does.
 *
 * In each list: `always` means later by itself; `tell` only with a word of `later`, since "I will tell
 * you" often means now; with a word of `open` it is an offer that still waits for the person, and with
 * one of `never` it speaks of something else. `#` stands for a number.
 */
import { LOCALES } from '../../shared/contract';
import { words } from '../messages/agent';

type TLists = (typeof words)['ko']['promises'];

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

function promisesIn(sentence: string, lists: TLists): boolean {
  const any = (list: readonly string[]) => list.some((word) => holds(sentence, word));
  if (any(lists.open) || any(lists.never)) return false;
  return any(lists.always) || (any(lists.tell) && any(lists.later));
}

export function promises(text: string): boolean {
  const sentences = normal(text).split(SENTENCE_END);
  return LOCALES.some((locale) =>
    sentences.some((sentence) => promisesIn(sentence, words[locale].promises)),
  );
}
