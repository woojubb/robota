/** What may not be kept, and what only when the person asked for it. */
import { carriesSecretValue } from '@robota-sdk/knowledge-wiki';

import en from './locales/en.json';
import ko from './locales/ko.json';

const anyOf = (words: readonly string[]): string => `(?:${words.join('|')})`;
const DASH = '[-\\u2010-\\u2015]';

/** Sixteen digits in fours, or fifteen as some cards have them, however they are set apart. */
const CARD =
  /(?<!\d)(?:\d{4}([\s.\-\u2010-\u2015]{0,3}\d{4}){3}|3[47]\d{2}[\s.\-\u2010-\u2015]{0,3}\d{6}[\s.\-\u2010-\u2015]{0,3}\d{5})(?!\d)/gu;
/** Six digits that are a day of birth, and seven more; also without the hyphen. */
const RESIDENT_NUMBER =
  /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[- ]?[1-8]\d{6}(?!\d)/u;

/** The last digit of a card follows from the others. An order or a parcel number has no such rule. */
function isCard(number: string): boolean {
  const digits = number.replace(/\D/gu, '');
  const sum = [...digits].reverse().reduce((total, digit, at) => {
    const value = Number(digit) * (at % 2 === 1 ? 2 : 1);
    return total + (value > 9 ? value - 9 : value);
  }, 0);
  return sum % 10 === 0;
}

/** Numbers that say when, how long, how many or whom to call, with the sign that may stand before them. */
const HARMLESS = new RegExp(
  `[:=]?\\s*(?<![\\w.])(?:${[
    '\\d{4}[-./]\\d{1,2}[-./]\\d{1,2}',
    `\\d{1,2}:\\d{2}(?:\\s*(?:~|${DASH})\\s*\\d{1,2}:\\d{2})?`,
    '\\d{1,2}/\\d{1,2}',
    `(?:0\\d{1,2}|1[568]\\d{2})${DASH}(?:\\d{3,4}${DASH})?\\d{4}`,
    `(?:\\d{1,2}\\s*(?:~|${DASH})\\s*)?${anyOf([...ko.amounts, ...en.amounts])}`,
  ].join('|')})(?!\\d)`,
  'giu',
);

/**
 * A secret said the way people say it: its name and soon after it the value ("the password is abcd1234"),
 * with a particle or how many digits it has in between. A value has a digit, and one that is a word with
 * something kept in it is the name of a place.
 */
const SAID = new RegExp(
  `(?:${anyOf(ko.secretNames)}|(?<![a-z])${anyOf(en.secretNames)}(?![a-z]))` +
    `\\s*${anyOf(ko.secretLinks)}?(?:\\s*${ko.howLong}${anyOf(ko.secretLinks)}?)?` +
    `(?:\\s+${anyOf(en.secretLinks)}(?![a-z]))*\\s*[:=]?\\s*([!-~]{4,})(?![!-~])(${ko.keptIn})?`,
  'giu',
);
const CARD_CHECK = new RegExp(
  `(?<![a-z])(?:cvc|cvv|cvn)(?![a-z])(?:\\s*${ko.number}|\\s+(?:code|number))?` +
    `\\s*${anyOf(ko.secretLinks)}?(?:\\s+${anyOf(en.secretLinks)})?[^\\p{L}\\p{N}]{0,3}\\d{3,4}(?!\\d)`,
  'iu',
);

const isSaid = ([, value = '', keptIn]: RegExpExecArray): boolean =>
  /\d/u.test(value) && !(keptIn && /[a-z]/iu.test(value));

/** Judged by the value and not by the words around it: to change a password may be remembered. */
export function isSecret(raw: string): boolean {
  const text = raw.normalize('NFKC').replace(HARMLESS, ' ');
  const withoutOthers = text.replace(CARD, (number) => (isCard(number) ? number : ' '));
  return (
    [...text.matchAll(CARD)].some(([number]) => isCard(number)) ||
    RESIDENT_NUMBER.test(withoutOthers) ||
    CARD_CHECK.test(text) ||
    [...text.matchAll(SAID)].some(isSaid) ||
    carriesSecretValue(withoutOthers)
  );
}

const PRIVATE = new RegExp(`${anyOf(ko.private)}|(?<![a-z])${anyOf(en.private)}(?![a-z])`, 'iu');

/** Health, faith, politics and the like, as far as the words show it. The model is told the same rule. */
export const isPrivate = (text: string): boolean => PRIVATE.test(text);
