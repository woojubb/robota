import { describe, expect, it } from 'vitest';

import { mayRead } from './robots.js';

const rules = (...lines: string[]) => lines.join('\n');
const page = (path: string) => new URL(path, 'https://site.example');
const may = (text: string, path: string) => mayRead(text, 'OurReader', page(path));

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

  it('cost little to read, whatever the site writes in them', () => {
    const started = Date.now();
    const text = rules('User-agent: *', `Disallow: /${'*a'.repeat(50_000)}b`);
    expect(may(text, `/${'a'.repeat(1_000)}`)).toBe(true);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
