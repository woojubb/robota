import { describe, expect, it } from 'vitest';

import { readBlocks, readInline, safeAddress } from '../reading.js';
import korean from './__fixtures__/korean.json';

describe('reading what a model wrote', () => {
  it('finds paragraphs, line breaks and simple lists, and keeps the numbers of a list', () => {
    expect(readBlocks('One\ntwo\n\n- a\n* b\n\n\u2022 c\n\n2. d\n\n3) e\r\nAfter 1.5 km')).toEqual([
      { kind: 'paragraph', lines: [['One'], ['two']] },
      { kind: 'list', ordered: false, start: 1, items: [['a'], ['b'], ['c']] },
      { kind: 'list', ordered: true, start: 2, items: [['d'], ['e']] },
      { kind: 'paragraph', lines: [['After 1.5 km']] },
    ]);
  });

  it('makes a link of an https address only, without the words and marks around it', () => {
    expect(readInline('See (https://example.com/a_(b)?x=1&y=2), or https://example.com.')).toEqual([
      'See (',
      { href: 'https://example.com/a_(b)?x=1&y=2' },
      '), or ',
      { href: 'https://example.com' },
      '.',
    ]);
    const { linkWithParticle: text, linkWithParticleHref: href } = korean;
    expect(readInline(text)).toContainEqual({ href });
    for (const other of [
      'http://example.com',
      'javascript:alert(1)',
      'https://me:secret@example.com/',
    ])
      expect(readInline(other)).toEqual([other]);
  });

  it('knows an address that can be opened without harm', () => {
    expect(safeAddress('https://example.com/a')?.hostname).toBe('example.com');
    for (const other of ['http://example.com', 'https://me@example.com', 'data:text/html,x', 'a'])
      expect(safeAddress(other)).toBeUndefined();
  });

  it('reads a named link only where it is told to, and says the address of one that cannot be opened', () => {
    const named = (text: string) => readInline(text, { named: true });
    expect(named('Tea at [the house](https://example.com/tea)!')).toEqual([
      'Tea at ',
      { href: 'https://example.com/tea', name: 'the house' },
      '!',
    ]);
    expect(named('[the house](http://example.com/tea) now')).toEqual([
      'the house (http://example.com/tea) now',
    ]);
    expect(named('[here](javascript:alert(1))')).toEqual(['[here](javascript:alert(1))']);
    expect(readInline('[a](https://example.com)')).toEqual([
      '[a](',
      { href: 'https://example.com' },
      ')',
    ]);
  });

  it('reads a closed pair of double asterisks as emphasis only where it is told to', () => {
    const bold = (text: string) => readInline(text, { bold: true });
    expect(bold('Until **8 pm**, see **https://example.com**.')).toEqual([
      'Until ',
      { strong: ['8 pm'] },
      ', see ',
      { strong: [{ href: 'https://example.com' }] },
      '.',
    ]);
    for (const text of ['**open', 'a ** b ** c', '****', '*one*', '__x__', '# Title'])
      expect(bold(text)).toEqual([text]);
    expect(readInline('**open**')).toEqual(['**open**']);
  });
});
