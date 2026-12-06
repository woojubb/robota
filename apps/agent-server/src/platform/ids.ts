import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { API_KEY_PREFIX } from '../contracts/index.js';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

function randomLower(length: number): string {
  const bytes = randomBytes(length);
  let out = '';
  for (const byte of bytes) out += ALPHABET[byte % ALPHABET.length];
  return out;
}

export function newProjectId(): string {
  return `p_${randomLower(16)}`;
}

export function newKeyId(): string {
  return `k_${randomLower(16)}`;
}

export function newApiKeySecret(): string {
  return API_KEY_PREFIX + randomBytes(32).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Constant-time comparison of two secrets of any length. */
export function secretsEqual(a: string, b: string): boolean {
  const left = createHash('sha256').update(a).digest();
  const right = createHash('sha256').update(b).digest();
  return timingSafeEqual(left, right);
}

export function utcDay(iso: string): string {
  return iso.slice(0, 10);
}
