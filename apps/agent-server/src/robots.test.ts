import { describe, expect, it } from 'vitest';

import { mayRead, rulesFor } from './robots.js';

const rules = (...lines: string[]) => lines.join('\n');
const page = (path: string) => new URL(path, 'https://site.example');
const may = (text: string, path: string) => mayRead(rulesFor(text, 'OurReader'), page(path));

describe("a site's rules for automated readers", () => {
  it('allow what no rule names, and everything when there are none', () => {
    expect(may('', '/a')).toBe(true);
    expect(may(rules('User-agent: *', 'Disallow: /private'), '/public')).toBe(true);
    expect(may(rules('User-agent: *', 'Disallow:'), '/a')).toBe(true);
    expect(may('<!doctype html><title>Not found</title>', '/a')).toBe(true);
  });

  it('hold for everybody under the star, unless a group names the reader', () => {
    const text = rules(
      'User-agent: *',
      'Disallow: /',
      '',
      'User-agent: OtherBot',
      'User-agent: ourreader # in any case',
      'Disallow: /private',
    );
    expect(may(text, '/a')).toBe(true);
    expect(may(text, '/private/a')).toBe(false);
    expect(may(rules('User-agent: OurReaderOther', 'Disallow: /'), '/a')).toBe(true);
    expect(may(rules('User-agent: *', 'Disallow: /'), '/a')).toBe(false);
  });

  it('add up over several groups of one name', () => {
    const text = rules(
      'User-agent: *',
      'Disallow: /a',
      'Crawl-delay: 10',
      'User-agent: *',
      'Disallow: /b',
    );
    expect(may(text, '/a')).toBe(false);
    expect(may(text, '/b')).toBe(false);
    expect(may(text, '/c')).toBe(true);
  });

  it('are decided by the longest one, and for permission when two are as long', () => {
    const text = rules('User-agent: *', 'Disallow: /', 'Allow: /news/', 'Disallow: /news/draft');
    expect(may(text, '/news/1')).toBe(true);
    expect(may(text, '/news/draft-1')).toBe(false);
    expect(may(text, '/other')).toBe(false);
    expect(may(rules('User-agent: *', 'Disallow: /a', 'Allow: /a'), '/a')).toBe(true);
  });

  it('may hold a star and an end, and count the query', () => {
    const text = rules(
      'User-agent: *',
      'Disallow: /*.pdf$',
      'Disallow: /*?print=',
      'Disallow: /x$',
    );
    expect(may(text, '/a/b.pdf')).toBe(false);
    expect(may(text, '/a/b.pdf?x=1')).toBe(true);
    expect(may(text, '/a?print=1')).toBe(false);
    expect(may(text, '/x')).toBe(false);
    expect(may(text, '/xy')).toBe(true);
  });

  it('name a path as it is written or as it is sent', () => {
    for (const path of ['/caf\u00e9', '/caf%c3%a9'])
      expect(may(rules('User-agent: *', `Disallow: ${path}`), '/caf\u00e9/menu')).toBe(false);
  });

  it('are kept once each, only those for the reader or else for everybody', () => {
    const text = rules(
      ...['User-agent: *', 'User-agent: OtherBot', 'User-agent: *'],
      ...['Disallow: /a', 'Allow: /a/b'],
      ...['User-agent: OtherBot', 'Disallow: /c'],
    );
    expect(rulesFor(text, 'OurReader')).toEqual([
      { allow: false, pattern: '/a' },
      { allow: true, pattern: '/a/b' },
    ]);
    const named = rules(text, 'User-agent: OurReader', 'User-agent: *', 'Disallow: /d');
    expect(rulesFor(named, 'OurReader')).toEqual([{ allow: false, pattern: '/d' }]);
  });

  it('are kept only so many and so long', () => {
    const many = Array.from({ length: 2_500 }, (_, i) => `Disallow: /${i}/`);
    const kept = rulesFor(rules('User-agent: *', ...many), 'OurReader');
    expect(kept).toHaveLength(2_000);
    expect(mayRead(kept, page('/0/'))).toBe(false);

    const long = (length: number) => `Disallow: /${'x'.repeat(length - 1)}`;
    const written = rules('User-agent: *', long(1_001), long(1_000));
    expect(rulesFor(written, 'OurReader').map(({ pattern }) => pattern.length)).toEqual([1_000]);
  });

  it('are kept only so many characters of, over all of them', () => {
    const long = Array.from({ length: 150 }, (_, i) => `Disallow: /${String(i).padEnd(999, 'x')}`);
    const kept = rulesFor(rules('User-agent: *', ...long, 'Disallow: /late'), 'OurReader');
    expect(kept).toHaveLength(100);
  });
});
