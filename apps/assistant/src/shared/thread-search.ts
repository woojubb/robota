import { LIMITS } from './contract/limits';

export function searchPhrase(value: unknown): string {
  if (typeof value !== 'string' || value.length > LIMITS.threadSearchChars || value.includes('\0')) return '';
  return value.trim().toLowerCase();
}

/** Leave room for the whole phrase and a little context on each side. */
export function excerpt(text: string, phrase: string): string {
  const at = text.toLowerCase().indexOf(phrase);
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
