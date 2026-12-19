// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Answer, OutLink } from '../Answer.js';

const html = (text: string) => render(<Answer text={text} bold named />).container;

describe('an answer on a page', () => {
  afterEach(cleanup);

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

  it('has paragraphs with their line breaks, lists, emphasis and links', () => {
    const container = html('One\n**two** https://example.com\n\n- a\n\n3. b');
    expect(container.querySelectorAll('p br')).toHaveLength(1);
    expect(container.querySelector('p strong')?.textContent).toBe('two');
    expect(container.querySelector('ul li')?.textContent).toBe('a');
    expect(container.querySelector('ol')?.start).toBe(3);
    expect(container.querySelector('a')?.href).toBe('https://example.com/');
  });

  it('has the look it is given and none of its own', () => {
    const { container } = render(<Answer className="said" text="a" />);
    expect(container.innerHTML).toBe('<div class="said"><p>a</p></div>');
  });
});

describe('a link to somewhere else', () => {
  afterEach(cleanup);

  it('opens beside the page, tells nothing about it and vouches for nothing', () => {
    const { container } = render(<OutLink href="https://example.com/a" />);
    const link = container.querySelector('a');
    expect(link?.target).toBe('_blank');
    expect(link?.rel.split(' ').sort()).toEqual(['nofollow', 'noopener', 'noreferrer', 'ugc']);
    expect(link?.textContent).toBe('https://example.com/a');
  });

  it('says where it leads beside its name, each apart so that neither can turn the other around', () => {
    const name = 'bank.example \u202egro.live';
    const { container } = render(
      <OutLink href="https://www.evil.example/x" name={name} siteClass="site" />,
    );
    const apart = [...container.querySelectorAll('bdi')].map(({ textContent }) => textContent);
    expect(apart).toEqual([name, 'evil.example']);
    expect(container.querySelector('.site')?.textContent).toBe(' evil.example');
    expect(container.querySelector('bdi bdi')).toBeNull();
  });

  it('is only its words when the address cannot be opened safely', () => {
    const { container } = render(<OutLink href="http://example.com" name="here" />);
    expect(container.innerHTML).toBe('<bdi>here</bdi>');
  });
});
