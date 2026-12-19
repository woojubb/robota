/**
 * Whether an answer says that something was kept, changed, removed, drafted or sent just now, or will be
 * told: all of it things only a tool does. The engine asks once more when none did.
 *
 * The word lists of the message files say it. A word of `keeps` is a claim by itself. One of `changes` is
 * said of anything in the world, so it counts only beside a word for what the assistant keeps (`things`),
 * of what the person has there, or where the sentence names nothing else that was changed; and always once
 * such a change was refused, since it is then what the answer speaks of. Of earlier doings, of others' and in
 * a question nothing is claimed.
 */
import { terms } from '@robota-sdk/service-kit';

import type { TLocale } from '../../shared/contract';
import { words } from '../messages/agent';
import { willTell } from './promises';
import { HANGUL, holds, normal, SENTENCE_END } from './sentences';

type TLists = (typeof words)['ko']['claims'];

/** What is known beside the words, when nothing was changed. */
export interface IKnown {
  /** A call that would have changed something was refused. */
  refused?: boolean;
  /** The titles on the agenda. */
  entries?: readonly string[];
  /** What is remembered, as it is written. */
  memories?: readonly string[];
}
/** What the person has, by the words that name it and by their terms. */
interface INamed {
  words: ReadonlySet<string>;
  terms: ReadonlySet<string>;
}

/** What somebody else says, or the title of something. */
const QUOTED =
  /"[^"\n]*"|\u201C[^\u201D\n]*\u201D|\u300C[^\u300D\n]*\u300D|\u300E[^\u300F\n]*\u300F/gu;
/** Shorter words that end like one who acts are mostly words of their own. */
const ACTOR_LETTERS = 3;
/** What can stand behind an English verb when it names no other object. */
const NO_OBJECT =
  /^\s*(?:$|[,.:;!]|(?:it|that|this|them|both|all|everything|for|to|on|at|from|as|and|so)(?![a-z]))/u;

/** `*` stands for any words of the same part of a sentence. */
const escaped = (text: string): string =>
  text === '*' ? '[^.,:;]+?' : text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Where a word of the lists stands, unless "not" stands right before it or it goes on as another form. */
function places(sentence: string, word: string, { not, goesOn }: TLists): number[] {
  const spelled = word.split(' ').map(escaped).join('\\s*');
  const pattern = HANGUL.test(word)
    ? `(?<!(?:^|[^\\p{L}])(?:${not.join('|')})\\s*)${spelled}(?!${goesOn.map(escaped).join('|')})`
    : `(?<![a-z'])${word.split(' ').map(escaped).join('\\s+')}(?![a-z])`;
  return [...sentence.matchAll(new RegExp(pattern, 'gu'))].map(
    ({ index, 0: found }) => index + found.length,
  );
}

const lettersOf = (sentence: string): string[] =>
  sentence.split(/[^\p{L}\p{N}#]+/u).filter((token) => token !== '');

const { objects, topics, actors } = words.ko.claims;
const endsWith = (token: string, particles: readonly string[]): boolean =>
  token.length > 1 && particles.some((particle) => token.endsWith(particle));
const isMarked = (token: string): boolean => endsWith(token, [...objects, ...topics, ...actors]);
/** The terms of words without what Korean puts behind them. */
const termsOf = (tokens: readonly string[]): string[] =>
  terms(tokens.map((token) => (isMarked(token) ? token.slice(0, -1) : token)).join(' '));

/** A title names its entry with any word. A Korean memory is about the words it marks, not the others. */
function namedBy({ entries = [], memories = [] }: IKnown): INamed {
  const tokens = [
    ...entries.flatMap((title) => lettersOf(title.toLowerCase())),
    ...memories.flatMap((text) => {
      const all = lettersOf(text.toLowerCase());
      return HANGUL.test(text) ? all.filter(isMarked) : all;
    }),
  ];
  return { words: new Set(tokens), terms: new Set(termsOf(tokens)) };
}

/** Whether the sentence speaks of something or somebody else: Korean marks both at the end of a word. */
function isElsewhere(sentence: string, end: number, lists: TLists, named: INamed): boolean {
  const isKept = lists.things.some((thing) => holds(sentence, thing));
  const isTheirs = (tokens: readonly string[]) =>
    isKept || termsOf(tokens).some((term) => named.terms.has(term));
  if (lists.objects.length === 0) {
    const [object = ''] = sentence.slice(end).split(/[.,:;]/u);
    return !NO_OBJECT.test(sentence.slice(end)) && !isTheirs(lettersOf(object));
  }
  const tokens = lettersOf(sentence);
  const isActor = (token: string) =>
    token.length >= ACTOR_LETTERS &&
    endsWith(token, lists.actors) &&
    !lists.self.includes(token) &&
    !named.words.has(token) &&
    !lists.things.some((thing) => token.includes(thing));
  // With the word before it: "dentist" names the entry also in "the dentist appointment".
  const changed = tokens.flatMap((token, at) =>
    endsWith(token, lists.objects) ? [tokens.slice(Math.max(0, at - 1), at + 1)] : [],
  );
  return tokens.some(isActor) || (changed.length > 0 && !changed.some(isTheirs));
}

function isDone(sentence: string, whole: string, lists: TLists, known: IKnown): boolean {
  const has = (list: readonly string[], text = sentence) => list.some((word) => holds(text, word));
  const stands = (list: readonly string[]) => list.flatMap((word) => places(sentence, word, lists));
  if (sentence.trimEnd().endsWith('?') || has(lists.never)) return false;
  if (lists.opens.some((word) => new RegExp(`^[^\\p{L}]*${word}[,.:;!]`, 'u').test(sentence)))
    return true;
  if (stands(lists.keeps).length > 0) return true;
  const isLetter = has(lists.letters);
  if (isLetter && stands(lists.sends).length > 0) return true;
  if (has(lists.letters, whole) && stands(lists.drafts).length > 0) return true;
  if (known.refused) return stands([...lists.changes, ...lists.sends]).length > 0;
  const changes = stands(lists.changes);
  if (changes.length === 0) return false;
  const named = namedBy(known);
  return changes.some((end) => !isElsewhere(sentence, end, lists, named));
}

export function claims(text: string, known: IKnown = {}): boolean {
  const whole = normal(text.replace(QUOTED, ' '));
  return whole.split(SENTENCE_END).some((sentence) => {
    const locale: TLocale = HANGUL.test(sentence) ? 'ko' : 'en';
    const { promises, claims: lists } = words[locale];
    if (promises.open.some((word) => holds(sentence, word))) return false;
    const isTold = willTell(sentence, locale) && !lists.never.some((word) => holds(sentence, word));
    return isTold || isDone(sentence, whole, lists, known);
  });
}
