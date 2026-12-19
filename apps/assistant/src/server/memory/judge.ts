/** What may not be kept, and what only when the person asked for it. */
import { carriesSecretValue } from '@robota-sdk/knowledge-wiki';

import en from './locales/en.json';
import ko from './locales/ko.json';

const anyOf = (words: readonly string[]): string => `(?:${words.join('|')})`;

/**
 * A secret said the way people say it: its name and right after it the value ("the password is abcd1234").
 * A number that only counts something, as in "change it by 2026", is followed by what it counts.
 */
const SAID = new RegExp(
  `(?:${anyOf(ko.secretNames)}|(?<![a-z])${anyOf(en.secretNames)}(?![a-z]))` +
    `\\s*${anyOf([...ko.secretLinks, ...en.secretLinks])}?\\s*[:=]?\\s*` +
    `([!-~]{4,})(?![!-~]|\\s*${anyOf(ko.countsAfterNumber)})`,
  'giu',
);
const DATE_OR_TIME = /^\d{1,4}(?:[-/.:]\d{1,2}){1,2}[.,]?$/u;
/** Six digits that are a day of birth, and seven more; also without the hyphen. */
const RESIDENT_NUMBER = /\b\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[- ]?[1-8]\d{6}\b/u;
const CARD_OF_FIFTEEN = /\b3[47]\d{2}[- ]?\d{6}[- ]?\d{5}\b/u;

export function isSecret(text: string): boolean {
  return (
    carriesSecretValue(text) ||
    RESIDENT_NUMBER.test(text) ||
    CARD_OF_FIFTEEN.test(text) ||
    [...text.matchAll(SAID)].some(
      ([, value = '']) => /\d/u.test(value) && !DATE_OR_TIME.test(value),
    )
  );
}

const PRIVATE = new RegExp(`${anyOf(ko.private)}|(?<![a-z])${anyOf(en.private)}(?![a-z])`, 'iu');

/** Health, faith, politics and the like, as far as the words show it. The model is told the same rule. */
export const isPrivate = (text: string): boolean => PRIVATE.test(text);
