// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Reply } from '../chat/Reply';

const html = (text: string) => render(<Reply text={text} />).container;

describe('an answer on the page', () => {
  afterEach(cleanup);

  it('reads the emphasis models write out of habit, and links an address', () => {
    const container = html('Open until **8 pm**, see https://example.com/hours.');
    expect(container.querySelector('.reply strong')?.textContent).toBe('8 pm');
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.com/hours');
  });

  it('never hides an address behind a name', () => {
    const text = '[our site](https://example.com) and [click](javascript:alert(1))';
    const container = html(text);
    expect(container.textContent).toBe(text);
    expect([...container.querySelectorAll('a')].map((link) => link.textContent)).toEqual([
      'https://example.com',
    ]);
  });
});
