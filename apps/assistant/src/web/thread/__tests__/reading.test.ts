import { describe, expect, it } from 'vitest';

import { readBlocks, readInline } from '../reading';
import korean from './__fixtures__/korean.json';

describe('reading what a model wrote', () => {
  it('finds paragraphs and lists, and keeps the numbers of a list', () => {
    expect(readBlocks('Two places.\nBoth open late.\n\n2. One\n\n3. Two\n- other')).toEqual([
      { kind: 'paragraph', lines: [['Two places.'], ['Both open late.']] },
      { kind: 'list', ordered: true, start: 2, items: [['One'], ['Two']] },
      { kind: 'list', ordered: false, start: 1, items: [['other']] },
    ]);
  });

  it('leaves markup as the characters it is', () => {
    expect(readInline('<img src=x onerror=alert(1)> *a* `b`')).toEqual([
      '<img src=x onerror=alert(1)> *a* `b`',
    ]);
  });

  it('makes a link of an https address only, without the words and marks around it', () => {
    expect(readInline('see https://example.com/a_(b). ok')).toEqual([
      'see ',
      { href: 'https://example.com/a_(b)' },
      '. ok',
    ]);
    expect(readInline(korean.particle)[0]).toEqual({ href: 'https://example.com/tea' });
    for (const text of [
      'http://example.com',
      'javascript:alert(1)',
      'https://me:secret@example.com/',
      '[here](javascript:alert(1))',
      '[here](http://example.com)',
    ])
      expect(readInline(text).every((part) => typeof part === 'string')).toBe(true);
  });

  it('reads a named link, and says the address of one that cannot be opened', () => {
    expect(readInline('Tea at [the house](https://example.com/tea)!')).toEqual([
      'Tea at ',
      { href: 'https://example.com/tea', name: 'the house' },
      '!',
    ]);
    expect(readInline('[the house](http://example.com/tea)')).toEqual([
      'the house (http://example.com/tea)',
    ]);
  });
});
