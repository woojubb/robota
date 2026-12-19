/** What is kept only when the person asked for it: health, faith, politics and the like. */
import en from './locales/en.json';
import ko from './locales/ko.json';

const PRIVATE = new RegExp(
  `(?:${ko.private.join('|')})|(?<![a-z])(?:${en.private.join('|')})(?![a-z])`,
  'iu',
);

/** As far as the words show it. The model is told the same rule. */
export const isPrivate = (text: string): boolean => PRIVATE.test(text);
