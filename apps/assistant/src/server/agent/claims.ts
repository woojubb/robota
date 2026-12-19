/**
 * Whether an answer says that something was kept, changed, removed, drafted or sent just now, or will be
 * told: all of it things only a tool does. The engine asks once more when none did.
 *
 * The word lists of the message files say it. A word of `keeps` is a claim by itself. One of `changes` is
 * said of anything in the world, so it counts only beside a word for what the assistant keeps (`things`),
 * or where the sentence names nothing else that was changed. Of earlier doings, of others' and in a
 * question nothing is claimed.
 */
import type { TLocale } from '../../shared/contract';
import { words } from '../messages/agent';
import { willTell } from './promises';
import { HANGUL, holds, normal, SENTENCE_END } from './sentences';

type TLists = (typeof words)['ko']['claims'];

/** What somebody else says, or the title of something. */
const QUOTED =
  /"[^"\n]*"|\u201C[^\u201D\n]*\u201D|\u300C[^\u300D\n]*\u300D|\u300E[^\u300F\n]*\u300F/gu;
/** Shorter words that end like one who acts are mostly words of their own. */
const ACTOR_LETTERS = 3;
/** What can stand behind an English verb when it names no other object. */
const NO_OBJECT =
  /^\s*(?:$|[,.:;!]|(?:it|that|this|them|both|all|everything|for|to|on|at|from|as|and|so)(?![a-z]))/u;

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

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

/** Whether the sentence speaks of something or somebody else: Korean marks both at the end of a word. */
function isElsewhere(sentence: string, end: number, lists: TLists, hasThing: boolean): boolean {
  if (lists.objects.length === 0) return !hasThing && !NO_OBJECT.test(sentence.slice(end));
  const tokens = lettersOf(sentence);
  const isActor = (token: string) =>
    token.length >= ACTOR_LETTERS &&
    lists.actors.some((particle) => token.endsWith(particle)) &&
    !lists.self.includes(token) &&
    !lists.things.some((thing) => token.includes(thing));
  const isObject = (token: string) =>
    token.length > 1 && lists.objects.some((particle) => token.endsWith(particle));
  return tokens.some(isActor) || (!hasThing && tokens.some(isObject));
}

function isDone(sentence: string, whole: string, lists: TLists): boolean {
  const has = (list: readonly string[], text = sentence) => list.some((word) => holds(text, word));
  const stands = (list: readonly string[]) => list.flatMap((word) => places(sentence, word, lists));
  if (sentence.trimEnd().endsWith('?') || has(lists.never)) return false;
  if (lists.opens.some((word) => new RegExp(`^[^\\p{L}]*${word}[,.:;!]`, 'u').test(sentence)))
    return true;
  if (stands(lists.keeps).length > 0) return true;
  const isLetter = has(lists.letters);
  if (isLetter && stands(lists.sends).length > 0) return true;
  if (has(lists.letters, whole) && stands(lists.drafts).length > 0) return true;
  const hasThing = has(lists.things);
  return stands(lists.changes).some((end) => !isElsewhere(sentence, end, lists, hasThing));
}

export function claims(text: string): boolean {
  const whole = normal(text.replace(QUOTED, ' '));
  return whole.split(SENTENCE_END).some((sentence) => {
    const locale: TLocale = HANGUL.test(sentence) ? 'ko' : 'en';
    const { promises, claims: lists } = words[locale];
    if (promises.open.some((word) => holds(sentence, word))) return false;
    const isTold = willTell(sentence, locale) && !lists.never.some((word) => holds(sentence, word));
    return isTold || isDone(sentence, whole, lists);
  });
}
