/** What is the service's own in signing in and naming: the session cookie's name and the address of an agent. */
import { randomBytes, sessionCookies, type ISessionLife } from '@robota-sdk/service-kit';

export const SESSION_LIFETIME_MS = 30 * 86_400_000;
export const SESSION: ISessionLife = { lifetimeMs: SESSION_LIFETIME_MS, renewed: false };

export const cookies = sessionCookies('desk_session', SESSION);
export const {
  name: cookieName,
  issue: sessionCookie,
  clear: clearedCookie,
  read: readSessionToken,
} = cookies;

const SLUG_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const SLUG_LENGTH = 10;
/** Ten characters without the look-alikes, each drawn without bias. */
export function randomSlug(): string {
  let slug = '';
  const limit = 256 - (256 % SLUG_ALPHABET.length);
  while (slug.length < SLUG_LENGTH) {
    for (const byte of randomBytes(16)) {
      if (byte < limit && slug.length < SLUG_LENGTH)
        slug += SLUG_ALPHABET[byte % SLUG_ALPHABET.length];
    }
  }
  return slug;
}
export const SLUG_PATTERN = /^[a-hj-km-np-z2-9]{10}$/u;
