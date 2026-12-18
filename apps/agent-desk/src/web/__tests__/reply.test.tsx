// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Reply } from '../chat/Reply';
import { readBlocks } from '../chat/reply-blocks';
import korean from './__fixtures__/korean.json';

const html = (text: string) => render(<Reply text={text} />).container;

describe('an answer on the page', () => {
  it.each([
    '<img src=x onerror=alert(1)>',
    '<script>alert(1)</script>',
    '- <b onclick="x()">bold</b>',
    '[click](javascript:alert(1))',
    'javascript:alert(1) data:text/html,<p>x</p>',
    'https://user:secret@example.com/ http://example.com',
  ])('shows markup and other addresses as the characters they are: %s', (text) => {
    const container = html(text);
    expect(container.querySelector('img, script, b, a, p p')).toBeNull();
    expect(container.textContent).toBe(text.replace(/^- /u, ''));
  });

  it('links a bare https address and nothing around it', () => {
    const container = html('See (https://example.com/a_(b)?x=1&y=2), or https://example.com.');
    const links = [...container.querySelectorAll('a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://example.com/a_(b)?x=1&y=2',
      'https://example.com',
    ]);
    for (const link of links) {
      expect(link.textContent).toBe(link.getAttribute('href'));
      expect(link.rel).toContain('noopener');
      expect(link.rel).toContain('nofollow');
    }
  });

  it('ends an address where a Korean particle follows it', () => {
    const container = html(korean.linkWithParticle);
    expect(container.querySelector('a')?.getAttribute('href')).toBe(korean.linkWithParticleHref);
    expect(container.textContent).toBe(korean.linkWithParticle);
  });

  it('reads a closed pair of double asterisks as emphasis, links inside it included', () => {
    const container = html('**Open** until **8 pm**, see **https://example.com/hours**.');
    expect([...container.querySelectorAll('strong')].map((node) => node.textContent)).toEqual([
      'Open',
      '8 pm',
      'https://example.com/hours',
    ]);
    expect(container.querySelector('strong a')?.getAttribute('href')).toBe(
      'https://example.com/hours',
    );
    expect(container.textContent).toBe('Open until 8 pm, see https://example.com/hours.');
    expect(html('**<img src=x>**').querySelector('img')).toBeNull();
    expect(html('- **Monday** closed').querySelector('li strong')?.textContent).toBe('Monday');
  });

  it.each([
    '**open',
    'a ** b ** c',
    '****',
    '**one\ntwo**',
    '*one*',
    '# Title',
    '`code` _x_',
    '__x__',
  ])('leaves every other mark as the characters they are: %j', (text) => {
    const container = html(text);
    expect(container.querySelector('strong, em, code, h1')).toBeNull();
    expect(container.textContent).toBe(text.replace('\n', ''));
  });

  it('reads paragraphs, line breaks and simple lists', () => {
    expect(
      readBlocks('One\ntwo\n\n- a\n- b\n\n2. c\n3) d\nAfter 1.5 km').map((block) =>
        block.kind === 'list' ? [block.ordered, block.start, block.items] : block.lines,
      ),
    ).toEqual([
      [['One'], ['two']],
      [false, 1, [['a'], ['b']]],
      [true, 2, [['c'], ['d']]],
      [['After 1.5 km']],
    ]);
  });
});
