import { describe, expect, it } from 'vitest';

import { sessionCookies } from '../cookies.js';

describe('the session cookie of two services', () => {
  const url = new URL('https://one.example/api');
  const one = sessionCookies('one_session', { lifetimeMs: 30 * 86_400_000, renewed: false });
  const other = sessionCookies('other_session', { lifetimeMs: 90 * 86_400_000, renewed: true });
  const token = 'a'.repeat(43);
  const bringing = (cookie: string) => new Request(url, { headers: { cookie } });

  it('carries the name and the length each gave it, bound to its host', () => {
    expect(one.name(url)).toBe('__Host-one_session');
    expect(one.issue(url, token)).toMatch(
      /^__Host-one_session=a{43}; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax; Secure$/u,
    );
    expect(other.issue(url, token)).toContain('; Max-Age=7776000;');
    expect(one.clear(url)).toMatch(/^__Host-one_session=; Max-Age=0;/u);
    expect(one.name(new URL('http://localhost:8787/'))).toBe('one_session');
  });

  it('is read only under its own name, and only when it looks like a token', () => {
    const request = bringing(`x=1; __Host-one_session=${token}`);
    expect(one.read(request, url)).toBe(token);
    expect(other.read(request, url)).toBeUndefined();
    expect(one.read(bringing('__Host-one_session=short'), url)).toBeUndefined();
    expect(one.read(bringing(`__Host-one_session=${token}"`), url)).toBeUndefined();
    expect(one.read(new Request(url), url)).toBeUndefined();
  });
});
