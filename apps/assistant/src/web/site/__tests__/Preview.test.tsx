// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { LocaleContext } from '../../app/words';
import { Preview } from '../Landing';
import { siteWords } from '../words';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each(['ko', 'en'] as const)('lets a visitor explore examples locally in %s', (locale) => {
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  const {
    hero: { day, examples },
    morning,
  } = siteWords[locale];
  render(
    <LocaleContext value={locale}>
      <Preview />
    </LocaleContext>,
  );
  const example = (name: string) => screen.getByRole('button', { name });
  expect(example(examples.agenda).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(example(examples.memory));
  expect(screen.getByRole('list', { name: examples.memory }).textContent).toContain(
    morning.remembers.answer,
  );
  expect(screen.queryByRole('list', { name: day.label })).toBeNull();
  fireEvent.click(example(examples.globe));
  expect(screen.getByRole('list', { name: examples.globe }).textContent).toContain(
    morning.looks.query,
  );
  fireEvent.click(example(examples.agenda));
  expect(screen.getByRole('list', { name: day.label }).textContent).toContain(day.told);
  expect(request).not.toHaveBeenCalled();
});
