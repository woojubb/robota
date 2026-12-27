import { LIMITS } from './contract/limits';

/** Match SQLite lower() without changing offsets in the original message. */
export const foldAscii = (text: string): string =>
  text.replace(/[A-Z]/gu, (letter) => letter.toLowerCase());

export function searchPhrase(value: unknown): string {
  if (typeof value !== 'string' || value.length > LIMITS.threadSearchChars || value.includes('\0')) return '';
  return value.trim();
}

export const phraseIndex = (text: string, phrase: string): number =>
  foldAscii(text).indexOf(foldAscii(phrase));

/** Leave room for the whole phrase and a little context on each side. */
export function excerpt(text: string, phrase: string): string {
  const at = phraseIndex(text, phrase);
  const before = Array.from(text.slice(0, at));
  const after = Array.from(text.slice(at + phrase.length));
  const context = 60;
  return [
    before.length > context ? '…' : '',
    before.slice(-context).join(''),
    text.slice(at, at + phrase.length),
    after.slice(0, context).join(''),
    after.length > context ? '…' : '',
  ].join('');
}
