import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export function secretMatches(value: string, secret: string): boolean {
  return timingSafeEqual(
    createHash('sha256').update(value).digest(),
    createHash('sha256').update(secret).digest(),
  );
}
export function hasTicket(
  bearer: string,
  owner: string,
  kind: 's1' | 'gr1' | 'gw1' | 'gd1',
  subject: string,
  now = Math.floor(Date.now() / 1000),
): boolean {
  const parts = bearer.split('.');
  if (
    parts.length !== 4 ||
    parts[0] !== kind ||
    parts[1] !== subject ||
    !/^[1-9]\d{0,10}$/.test(parts[2]) ||
    !/^[A-Za-z0-9_-]{43}$/.test(parts[3])
  )
    return false;
  const expiry = Number(parts[2]);
  if (expiry <= now || expiry > now + 300) return false;
  return secretMatches(
    parts[3],
    createHmac('sha256', owner).update(parts.slice(0, 3).join('.')).digest('base64url'),
  );
}
