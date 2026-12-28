// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { capture } from '../../../shared/__tests__/browser-capture';
import { LOCALES, type IBrowserPreview } from '../../../shared/contract';
import { standInBrowser } from '../../app/__tests__/browser';
import { item } from '../../app/__tests__/person';
import { Shell } from '../../app/Shell';
import { dialogGaps, renderOnDesk } from '../../dev/render';
import { words } from '../../messages/thread';

const turn = { id: 'turn-1', state: 'working', doing: 'reading' } as const;
const items = [item(1, { turn: turn.id })];
const first = { title: 'First', site: 'tea.example.org', action: 'open', capture } as const;
const next = {
  ...first,
  title: '<img src="https://other.example.org">',
  action: 'scroll',
} as const;
const preview = (frames: IBrowserPreview['frames'] = [first]): IBrowserPreview => ({
  person: 'p1',
  turn: turn.id,
  expiresAt: performance.now() + 300_000,
  frames,
});
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const picture = () => screen.getByRole<HTMLImageElement>('img');

beforeEach(() => {
  vi.useFakeTimers();
  dialogGaps();
  standInBrowser();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/app');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(LOCALES)(
  'shows the newest view while working and a temporary, browsable gallery on the answer in %s',
  (locale) => {
    const t = words[locale].browser;
    const { update } = renderOnDesk(
      <Shell />,
      { person: 'p1', turn, browser: [preview()] },
      {},
      locale,
    );
    expect(picture().src).toBe(`data:image/jpeg;base64,${capture.jpeg}`);
    expect(picture().alt).toContain(first.site);
    expect(screen.getByText(first.title)).toBeTruthy();
    const browser = [preview([first, next])];
    update({ browser });
    expect(screen.getByText(next.title)).toBeTruthy();
    expect(document.images).toHaveLength(1);
    update({ turn: undefined, items });
    expect(screen.getByText(next.title)).toBeTruthy();
    fireEvent.click(button(t.previous));
    expect(screen.getByText(first.title)).toBeTruthy();
    fireEvent.click(button(t.expand));
    const dialog = within(screen.getByRole('dialog', { name: t.title }));
    fireEvent.click(dialog.getByRole('button', { name: t.next }));
    expect(dialog.getByRole('img').getAttribute('src')).toBe(
      `data:image/jpeg;base64,${capture.jpeg}`,
    );
    expect(screen.getByText(next.title)).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: t.close }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(picture().src).toContain(capture.jpeg);
    fireEvent.click(button(t.expand));
    act(() => vi.advanceTimersByTime(300_000));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.images).toHaveLength(0);
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(capture.jpeg);
  },
);

it('drops an expanded view when the person changes and ignores invalid captures and unrelated turns', () => {
  const browser = [preview()];
  const { update } = renderOnDesk(<Shell />, { person: 'p1', browser, items });
  fireEvent.click(button(words.en.browser.expand));
  update({ person: 'p2' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.images).toHaveLength(0);
  update({ person: 'p1', items: [item(1, { turn: 'different' })] });
  expect(document.images).toHaveLength(0);
  update({
    items,
    browser: [preview([{ ...first, capture: { ...capture, jpeg: 'https://other.example.org' } }])],
  });
  expect(document.images).toHaveLength(0);
  update({ browser });
  expect(document.images).toHaveLength(1);
  update({ browser: undefined });
  expect(document.images).toHaveLength(0);
});
