/** A letter as the person approves it: the checks, and whether its address is one they know. */
import { bounded, normalizeEmail } from '@robota-sdk/service-kit';

import { LIMITS, type ILetter } from '../../shared/contract';
import type { IThread } from '../person/ports';

/** The letter cleaned, or the name of the first part that cannot be sent. */
export function checkLetter(value: unknown): ILetter | keyof ILetter {
  const given = (typeof value === 'object' && value !== null ? value : {}) as Partial<
    Record<keyof ILetter, unknown>
  >;
  const to = normalizeEmail(given.to);
  const subject = bounded(given.subject, LIMITS.letterSubjectChars);
  const body = bounded(given.body, LIMITS.letterChars, { multiline: true });
  if (to === undefined) return 'to';
  if (subject === undefined) return 'subject';
  return body === undefined ? 'body' : { to, subject, body };
}

/** Enough to get past what the assistant itself said about an address. */
const ITEMS = 50;
/** What would make it the end, or the beginning, of a longer address. */
const GOES_BEFORE = /[a-z0-9._%+-]$/u;
const GOES_ON = /^(?:[a-z0-9-]|\.[a-z0-9])/u;

function holds(words: string, address: string): boolean {
  const text = words.toLowerCase();
  for (let at = text.indexOf(address); at >= 0; at = text.indexOf(address, at + 1))
    if (!GOES_BEFORE.test(text.slice(0, at)) && !GOES_ON.test(text.slice(at + address.length)))
      return true;
  return false;
}

/** Whether the person wrote this address: before, or in the words that `turn` answers now. */
export function isFamiliar(thread: IThread, address: string, turn: string): boolean {
  const before = thread.find([address], ITEMS).filter(({ role }) => role === 'user');
  const now = thread.ofTurns([turn]).filter(({ who }) => who === 'person');
  return [...before, ...now].some(({ text }) => holds(text, address));
}
