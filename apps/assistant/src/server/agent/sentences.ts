/** How the word lists of the message files are compared with what was written, sentence by sentence. */
export const SENTENCE_END = /(?<=[.!?\u2026])\s+|\n+/u;
export const HANGUL = /\p{Script=Hangul}/u;
/** Spaces in Korean are a matter of taste, so they are compared without. */
const dense = (text: string): string => text.replace(/\s+/gu, '');
export const normal = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[\u2018\u2019]/gu, "'")
    .replace(/\d+/gu, '#');

/** Both as `normal` gives them. */
export function holds(sentence: string, word: string): boolean {
  if (HANGUL.test(word)) return dense(sentence).includes(dense(word));
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(`(?<![a-z'])${escaped}(?![a-z])`, 'u').test(sentence);
}
