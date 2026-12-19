// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pickLocale } from '../locale';
import { contactLink } from '../site/app/contact-link';
import { pageAddress } from '../site/app/page-address';
import { readTextFile } from '../site/app/read-text-file';
import { readGuide } from '../site/guide';
import { navigate, readRoute, setLeaveGuard } from '../site/router';
import korean from './__fixtures__/korean.json';

describe('pickLocale', () => {
  const browser = ['ko-KR', 'en'];
  it('asks the address, then the saved choice, then the content, then the browser', () => {
    const all = { path: '/en', saved: 'en', content: 'en', browser } as const;
    expect(pickLocale({ ...all, search: '?lang=ko' })).toBe('ko');
    expect(pickLocale({ search: '?lang=xx', path: '/ko', saved: 'en', browser: [] })).toBe('ko');
    expect(pickLocale({ search: '', path: '/app', saved: 'en', browser })).toBe('en');
    expect(pickLocale({ search: '', saved: null, content: 'en', browser })).toBe('en');
    expect(pickLocale({ search: '', browser })).toBe('ko');
    expect(pickLocale({ search: '', browser: ['fr-FR'] })).toBe('en');
  });
});

describe('readRoute', () => {
  it('knows the real addresses and only those', () => {
    for (const path of ['/', '/ko', '/en/']) expect(readRoute(path)).toEqual({ page: 'landing' });
    expect(readRoute('/terms')).toEqual({ page: 'terms' });
    expect(readRoute('/app')).toEqual({ page: 'desk' });
    expect(readRoute('/app/agents/a1')).toEqual({ page: 'agent', id: 'a1', tab: 'knowledge' });
    expect(readRoute('/app/agents/a1/share')).toEqual({ page: 'agent', id: 'a1', tab: 'share' });
    for (const path of [
      '/nope',
      '/ko/app',
      '/app/agents',
      '/app/agents/a1/nope',
      '/terms/x',
      '/app/agents/%E0%A4%A',
    ])
      expect(readRoute(path)).toEqual({ page: 'missing' });
  });
});

describe('leaving a page with unsaved changes', () => {
  beforeEach(() => navigate('/app', { force: true }));
  afterEach(() => setLeaveGuard(undefined));
  it('asks first, and goes on only when told to', () => {
    const ask = vi.fn();
    setLeaveGuard(ask);
    navigate('/app/account');
    expect(location.pathname).toBe('/app');
    ask.mock.calls[0]?.[0]();
    expect(location.pathname).toBe('/app/account');
    navigate('/app');
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

describe('readGuide', () => {
  it('takes the agent of the language, else another one, else none', () => {
    const content = 'en:abcdefghjk ko:mnpqrstuvw';
    expect(readGuide(content, 'ko')).toBe('mnpqrstuvw');
    expect(readGuide('en:abcdefghjk', 'ko')).toBe('abcdefghjk');
    for (const broken of ['', '  ', 'en:', ':x', 'abc'])
      expect(readGuide(broken, 'en')).toBeUndefined();
  });
});

describe('contactLink', () => {
  it('writes to an address, calls a number and leaves anything else alone', () => {
    expect(contactLink(' dana@example.com ')).toBe('mailto:dana@example.com');
    expect(contactLink('+1 (555) 010-4477')).toBe('tel:+15550104477');
    for (const other of [
      'Room 2',
      '12-15',
      'a@b',
      'x@example.com?bcc=y@example.com',
      'javascript:1',
    ])
      expect(contactLink(other)).toBeUndefined();
  });
});

describe('pageAddress', () => {
  it('takes an address the way people type it', () => {
    expect(pageAddress(' example.com/hours ')).toBe('https://example.com/hours');
    expect(pageAddress('http://example.com')).toBe('http://example.com');
    for (const other of ['', 'our hours', 'localhost', 'ftp://example.com', 'javascript:alert(1)'])
      expect(pageAddress(other)).toBeUndefined();
  });
});

describe('readTextFile', () => {
  const file = (name: string, content: string | Uint8Array<ArrayBuffer>) => {
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    const made = new File([bytes], name);
    // jsdom's File cannot be read as bytes.
    made.arrayBuffer = async () => Uint8Array.from(bytes).buffer;
    return made;
  };
  it('reads text and names the entry after the file', async () => {
    expect(await readTextFile(file('opening_hours-2026.MD', ' Open at 9 \n'))).toEqual({
      title: 'opening hours 2026',
      text: 'Open at 9',
    });
  });
  it('refuses what is not text, has none or is too long', async () => {
    expect(await readTextFile(file('menu.pdf', 'x'))).toEqual({ problem: 'type' });
    expect(await readTextFile(file('picture.txt', 'a\0b'))).toEqual({ problem: 'type' });
    expect(await readTextFile(file('empty.txt', ' \n'))).toEqual({ problem: 'empty' });
    expect(await readTextFile(file('long.txt', 'a'.repeat(60_001)))).toEqual({ problem: 'long' });
  });
  it('reads a file saved in the older Korean encoding', async () => {
    const result = await readTextFile(file('a.txt', new Uint8Array([0xbe, 0xc8, 0xb3, 0xe7])));
    expect(result).toMatchObject({ text: korean.composing });
  });
});
