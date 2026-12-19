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
const BEFORE = "[a-z0-9.!#$%&'*+/=?^_`{|}~@-]";

/** Whether the person wrote this address, and not just a longer one that holds it. */
export function isFamiliar(thread: IThread, address: string): boolean {
  const literal = address.replace(/[\\^$.*+?()[\]{}|/-]/gu, '\\$&');
  const whole = new RegExp(`(?<!${BEFORE})${literal}(?![a-z0-9-]|\\.[a-z0-9])`, 'u');
  return thread
    .find([address], ITEMS)
    .some(({ role, text }) => role === 'user' && whole.test(text.toLowerCase()));
}
