import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  hashCode,
  hashToken,
  newSessionToken,
  randomCode,
  randomId,
  safeEqual,
} from '@robota-sdk/service-kit';

import {
  SLUG_PATTERN,
  clearedCookie,
  cookieName,
  randomSlug,
  readSessionToken,
  sessionCookie,
} from '../sign-in';

afterEach(() => vi.restoreAllMocks());

describe('codes', () => {
  it('are six digits', () => {
    for (let i = 0; i < 500; i += 1) expect(randomCode()).toMatch(/^\d{6}$/u);
  });

  it('are drawn again when the value would skew the remainder', () => {
    const values = [0xffffffff, 0xfffffff0, 12_345];
    const spy = vi.spyOn(crypto, 'getRandomValues').mockImplementation(((array: Uint8Array) => {
      new DataView(array.buffer).setUint32(0, values.shift() ?? 0);
      return array;
    }) as typeof crypto.getRandomValues);
    expect(randomCode()).toBe('012345');
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('are digested bound to the address and the secret', async () => {
    const a = await hashCode('s'.repeat(32), 'a@x.com', '123456');
    expect(a).toMatch(/^[0-9a-f]{64}$/u);
    expect(a).not.toContain('123456');
    expect(await hashCode('s'.repeat(32), 'a@x.com', '123456')).toBe(a);
    expect(await hashCode('s'.repeat(32), 'b@x.com', '123456')).not.toBe(a);
    expect(await hashCode('t'.repeat(32), 'a@x.com', '123456')).not.toBe(a);
  });
});

describe('identifiers', () => {
  it('make 128-bit ids of url-safe characters', () => {
    const id = randomId();
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    expect(randomId()).not.toBe(id);
  });

  it('make slugs without look-alikes', () => {
    const slugs = new Set<string>();
    for (let i = 0; i < 300; i += 1) {
      const slug = randomSlug();
      expect(slug).toMatch(SLUG_PATTERN);
      expect(slug).not.toMatch(/[01ilo]/u);
      slugs.add(slug);
    }
    expect(slugs.size).toBe(300);
  });

  it('make 256-bit session tokens that are digested for storage', async () => {
    const token = newSessionToken();
    expect(token.length).toBe(43);
    expect(await hashToken('s'.repeat(32), token)).not.toContain(token);
  });

  it('compare equal strings only', async () => {
    expect(await safeEqual('k'.repeat(32), 'abc', 'abc')).toBe(true);
    expect(await safeEqual('k'.repeat(32), 'abc', 'abd')).toBe(false);
    expect(await safeEqual('k'.repeat(32), 'abc', 'abcd')).toBe(false);
  });
});

describe('cookies', () => {
  const https = new URL('https://desk.example/api');
  const loopback = new URL('http://localhost:8797/api');

  it('are host-bound, secure and unreadable by scripts', () => {
    expect(cookieName(https)).toBe('__Host-desk_session');
    const cookie = sessionCookie(https, 'tok');
    for (const part of [
      '__Host-desk_session=tok',
      'Secure',
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
      'Max-Age=2592000',
    ])
      expect(cookie).toContain(part);
    expect(cookie).not.toContain('Domain');
  });

  it('are plain only on http loopback', () => {
    expect(cookieName(loopback)).toBe('desk_session');
    expect(sessionCookie(loopback, 'tok')).not.toContain('Secure');
    expect(cookieName(new URL('http://desk.example/'))).toBe('__Host-desk_session');
    expect(clearedCookie(https)).toContain('Max-Age=0');
  });

  it('are read by name', () => {
    const token = 'a'.repeat(43);
    const request = new Request('https://desk.example/', {
      headers: { cookie: `other=1; __Host-desk_session=${token}; x=y` },
    });
    expect(readSessionToken(request, https)).toBe(token);
    expect(
      readSessionToken(
        new Request('https://desk.example/', { headers: { cookie: 'desk_session=abc' } }),
        https,
      ),
    ).toBeUndefined();
  });
});
