/** What a query finds. At a personal scale a ranking a person can follow beats one they cannot. */
import { terms } from '@robota-sdk/service-kit';

import ko from './locales/ko.json';

/** What a ranking reads of a thing: what it is called, and what is said of it. */
export interface IRankable {
  readonly title: string;
  readonly text: string;
}
/** The things that share something with the query, best first; equals stay in the order they came in. */
export type TRank = <T extends IRankable>(
  things: readonly T[],
  query: string,
) => readonly { readonly thing: T; readonly score: number }[];

const runsOf = (text: string): string[] =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u);

export const wordsOf = (text: string): string[] => runsOf(text).filter((run) => run.length > 1);

const best = <T>(found: readonly { thing: T; score: number }[]) =>
  found.filter(({ score }) => score > 0).sort((a, b) => b.score - a.score);

/** By how many words of the query a thing holds. */
export const rankByWords: TRank = (things, query) => {
  const wanted = [...new Set(wordsOf(query))];
  return best(
    things.map((thing) => {
      const held = new Set(wordsOf(`${thing.title} ${thing.text}`));
      return { thing, score: wanted.filter((word) => held.has(word)).length };
    }),
  );
};

const TITLE_WEIGHT = 2;
/** The first character of a short run says less than a pair of characters. */
const FIRST_WEIGHT = 0.5;
const ENDINGS = new Set(ko.endings);
const SHORT_RUN = /^[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{1,2}$/u;

/** What a query looks for: its words, and pairs of characters where words are written with their endings. */
export const searchTerms = (query: string): string[] => {
  const all = [...new Set(terms(query))];
  const telling = all.filter((term) => !ENDINGS.has(term));
  return telling.length > 0 ? telling : all;
};

/** A noun of one syllable with a particle attached is only found by its first character. */
const firstsOf = (text: string): string[] =>
  runsOf(text)
    .filter((run) => SHORT_RUN.test(ENDINGS.has(run.slice(1)) ? run.slice(0, 1) : run))
    .map((run) => `first:${[...run][0]}`);

const heldIn = (text: string): Set<string> => new Set([...terms(text), ...firstsOf(text)]);

/**
 * By the terms a thing shares with the query, where Hangul, Han and Kana count in pairs of characters, so
 * a noun is found with a particle attached. A rare term weighs more than a common one, because pairs from
 * the middle of words are shared by statements that have nothing to do with each other.
 */
export const rankByPairs: TRank = (things, query) => {
  const held = things.map(({ title, text }) => ({ title: heldIn(title), text: heldIn(text) }));
  const weights = [...new Set([...searchTerms(query), ...firstsOf(query)])].map((term) => {
    const holding = held.filter(({ title, text }) => title.has(term) || text.has(term)).length;
    const rarity = holding === 0 ? 0 : Math.log(1 + things.length / holding);
    return [term, term.startsWith('first:') ? rarity * FIRST_WEIGHT : rarity] as const;
  });
  return best(
    things.map((thing, index) => {
      const { title, text } = held[index]!;
      const score = weights.reduce(
        (sum, [term, weight]) =>
          sum + (title.has(term) ? weight * TITLE_WEIGHT : text.has(term) ? weight : 0),
        0,
      );
      return { thing, score };
    }),
  );
};
