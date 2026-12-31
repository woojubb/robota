// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { LOCALES } from '../../../shared/contract';
import { renderOnDesk } from '../../dev/render';
import { words } from '../../messages/app';
import { words as thread } from '../../messages/thread';
import { Shell } from '../Shell';
import { standInBrowser } from './browser';

const current = '/assets/index-abcd0123.js';
const changed = '/assets/index-z2_B-b0Q.js';
const moduleTag = (src: string) => `<script type="module" crossorigin src="${src}"></script>`;
const page = (html: string) =>
  new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
const visibility = (state: DocumentVisibilityState) => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  fireEvent(document, new Event('visibilitychange'));
};

let script: HTMLScriptElement;
beforeEach(() => {
  vi.useFakeTimers();
  standInBrowser();
  localStorage.clear();
  history.replaceState(null, '', '/app?at=42');
  script = document.createElement('script');
  script.type = 'module';
  script.src = current;
  document.head.append(script);
});
afterEach(() => {
  cleanup();
  script.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each(LOCALES)(
  'offers the changed app on resume without disturbing a draft in %s',
  async (locale) => {
    const fetch = vi.fn(async () => page(moduleTag(changed)));
    vi.stubGlobal('fetch', fetch);
    const { desk, calls } = renderOnDesk(<Shell />, { items: [] }, {}, locale);
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: thread[locale].box.label,
    });
    box.focus();
    fireEvent.change(box, { target: { value: 'Keep this draft' } });
    visibility('hidden');
    await act(async () => vi.advanceTimersByTimeAsync(30 * 60_000));
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => visibility('visible'));
    expect(fetch).toHaveBeenCalledWith(
      '/app',
      expect.objectContaining({
        mode: 'same-origin',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      }),
    );
    const link = screen.getByRole('link', { name: words[locale].newBuild });
    expect(link.getAttribute('href')).toBe('/app');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.closest('[role="status"]')).toBeTruthy();
    visibility('hidden');
    await act(async () => visibility('visible'));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(location.search).toBe('?at=42');
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe('Keep this draft');
    expect(desk.kept.read().draft).toBe(box.value);
    expect(calls).toEqual([]);
  },
);

const poll = () => act(async () => vi.advanceTimersByTimeAsync(10 * 60_000));

it('checks a long-lived visible page and hides the link for offline or inconclusive results', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(page(moduleTag(current)))
    .mockResolvedValueOnce(page(moduleTag(changed)))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(page(moduleTag('https://outside.example' + changed)))
    .mockResolvedValueOnce(page(moduleTag(changed) + moduleTag(current)))
    .mockResolvedValueOnce(
      new Response(moduleTag(changed), { headers: { 'content-type': 'text/plain' } }),
    )
    .mockResolvedValueOnce(
      new Response(moduleTag(changed), { status: 503, headers: { 'content-type': 'text/html' } }),
    );
  vi.stubGlobal('fetch', fetch);
  const { update } = renderOnDesk(<Shell />);
  const link = () => screen.queryByRole('link', { name: words.en.newBuild });
  await poll();
  expect(link()).toBeNull();
  await poll();
  expect(link()).toBeTruthy();
  update({ offline: true });
  expect(link()).toBeNull();
  await poll();
  expect(fetch).toHaveBeenCalledTimes(2);
  await act(async () => update({ offline: false }));
  expect(link()).toBeNull();
  for (let i = 0; i < 4; ++i) {
    await poll();
    expect(link()).toBeNull();
  }
  expect(fetch).toHaveBeenCalledTimes(7);
});

it('never examines unrelated builds or fetches when the entry point is unknown', async () => {
  script.src = '/app/main.tsx';
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  renderOnDesk(<Shell />);
  visibility('hidden');
  visibility('visible');
  await poll();
  expect(fetch).not.toHaveBeenCalled();
});

it('abandons a pending response on hide and ignores it when the tab returns', async () => {
  let finish: (response: Response) => void = () => {};
  const fetch = vi.fn<typeof globalThis.fetch>(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal('fetch', fetch);
  renderOnDesk(<Shell />);
  await poll();
  visibility('hidden');
  expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  visibility('visible');
  await act(async () => finish(page(moduleTag(changed))));
  expect(screen.queryByRole('link', { name: words.en.newBuild })).toBeNull();
});
