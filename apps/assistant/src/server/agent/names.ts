/**
 * What must not leave with a web search: the person's address and the names the assistant knows, whole and
 * in the parts people search by. A part that is an everyday word is left out, since a search without it
 * could not be made and it names nobody to a stranger; so is a name that is only such a word, or that only
 * says what somebody is to the person.
 */
import {
  MAX_WITHHELD_WORDS,
  MAX_WITHHELD_WORD_CHARS,
} from '@robota-sdk/agent-platform-robota/contract';
import { cut, wellFormed } from '@robota-sdk/service-kit';

import type { IProfile } from '../../shared/contract';
import { words } from '../messages/agent';
import { HANGUL } from './sentences';

/** What of the body of a request these may fill. */
const MAX_WITHHELD_BYTES = 16_000;

const LATIN = /^[\p{Script=Latin}\p{M}'\u2019-]+$/u;
const LATIN_LETTERS = 3;
const { honorific } = words.ko.manner;
const { surnames, pairs } = words.ko.names;
const listed = (of: 'nobody' | 'everyday') =>
  new Set([...words.ko.names[of], ...words.en.names[of]]);
const NOBODY = listed('nobody');
const EVERYDAY = listed('everyday');

const isIn = (list: ReadonlySet<string>, word: string) => list.has(word.toLowerCase());
const unique = (all: readonly string[]): string[] => [...new Set(all)];

/** The given name of a whole Korean name; none of a word that does not begin with a family name. */
function givenName(token: string): string | undefined {
  if (token.length === 4 && pairs.some((pair) => token.startsWith(pair))) return token.slice(2);
  const isWhole = token.length === 3 || token.length === 4;
  return isWhole && surnames.includes(token.charAt(0)) ? token.slice(1) : undefined;
}

function koreanParts(tokens: readonly string[]): string[] {
  const named = tokens.filter((token) => token.length > 1 && !pairs.includes(token));
  return named.flatMap((token) => {
    const given = givenName(token);
    if (given) return [token, given];
    // Two syllables are a name where nothing else in it could be one.
    return token.length === 2 && named.length === 1 ? [token] : [];
  });
}

/** A name and what of it must not be searched for. */
export function partsOf(name: string): string[] {
  const whole = wellFormed(name).trim();
  const tokens = whole
    .split(/[^\p{L}\p{M}'\u2019-]+/u)
    .map((token) =>
      token.length > 1 && token.endsWith(honorific) ? token.slice(0, -honorific.length) : token,
    )
    .filter((token) => token !== '');
  const own = tokens.filter((token) => !isIn(NOBODY, token));
  const [only = ''] = own;
  if (whole === '' || (tokens.length > 0 && own.length === 0)) return [];
  if (tokens.length === 1 && isIn(EVERYDAY, only)) return [];
  const told = own.filter((token) => !isIn(EVERYDAY, token));
  const parts = [
    ...told.filter((token) => LATIN.test(token) && token.length >= LATIN_LETTERS),
    ...koreanParts(told.filter((token) => HANGUL.test(token))).filter(
      (part) => !isIn(EVERYDAY, part) && !isIn(NOBODY, part),
    ),
  ];
  return unique([whole, ...parts]);
}

/**
 * The names that stand in what this run reads come first, then the person's own, then the others by when
 * they were last spoken of, as far as the platform takes them.
 */
export function withheldNames(
  { email, callMe }: Pick<IProfile, 'email' | 'callMe'>,
  names: readonly string[],
  lastSpokenOf: (name: string) => string,
  read: string,
): string[] {
  const text = read.toLowerCase();
  const known = unique(names).map((name) => ({ parts: partsOf(name), last: lastSpokenOf(name) }));
  const isRead = ({ parts }: { parts: string[] }) =>
    parts.some((part) => text.includes(part.toLowerCase()));
  const others = known
    .filter((one) => !isRead(one))
    .toSorted((one, other) => other.last.localeCompare(one.last));
  const all = [
    ...known.filter(isRead).flatMap(({ parts }) => parts),
    email,
    ...partsOf(callMe ?? ''),
    ...others.flatMap(({ parts }) => parts),
  ].map((word) => cut(word, MAX_WITHHELD_WORD_CHARS).trim());
  let room = MAX_WITHHELD_BYTES;
  return unique(all)
    .slice(0, MAX_WITHHELD_WORDS)
    .filter((word) => {
      room -= new TextEncoder().encode(JSON.stringify(word)).length + 1;
      return word !== '' && room >= 0;
    });
}
