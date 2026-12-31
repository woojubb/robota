// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { capture } from '../../../shared/__tests__/browser-capture';
import { LOCALES, type IBrowserFrame } from '../../../shared/contract';
import { standInBrowser } from '../../app/__tests__/browser';
import { item, profile } from '../../app/__tests__/person';
import { Shell } from '../../app/Shell';
import { dialogGaps, renderOnDesk } from '../../dev/render';
import { words } from '../../messages/browser-handoff';
import { words as thread } from '../../messages/thread';

const mine = (text: string) => item(1, { who: 'person', cause: 'said', text, turn: 't' });
const url = 'https://shop.example.org/checkout';
const t = words.en;
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const view = (frame: Partial<IBrowserFrame> = {}) => ({
  turn: 't',
  person: 'p1',
  expiresAt: performance.now() + 5_000,
  frames: [
    {
      title: 'Article',
      site: 'shop.example.org',
      action: 'search' as const,
      url: 'https://shop.example.org/search?q=tea',
      capture,
      ...frame,
    },
  ],
});

it('identifies the chosen public browser before send and explains a revoked grant', () => {
  const allowed = { ...profile, testBrowserAllowed: true };
  const { update } = renderOnDesk(<Shell />, { profile: allowed });
  const labels = thread.en.browser;
  expect(screen.getByText(labels.managed)).toBeTruthy();
  update({ profile: { ...allowed, browserHost: 'test' } });
  expect(screen.getByText(labels.test)).toBeTruthy();
  const box = screen.getByRole('textbox', { name: thread.en.box.label });
  fireEvent.change(box, { target: { value: 'Click the blue button on https://shop.example.org' } });
  expect(screen.getByText(labels.vision)).toBeTruthy();
  update({ profile: { ...profile, browserHost: 'test' } });
  expect(screen.getByText(labels.paused)).toBeTruthy();
  expect(screen.queryByText(labels.vision)).toBeNull();
});

beforeEach(() => {
  vi.useFakeTimers();
  dialogGaps();
  standInBrowser();
  localStorage.clear();
  history.replaceState(null, '', '/app');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each(LOCALES)(
  'offers a private review without sending or clearing the draft in %s',
  (locale) => {
    const say = vi.fn();
    const { calls, desk } = renderOnDesk(<Shell />, { items: [], say }, {}, locale);
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: thread[locale].box.label,
    });
    const labels = words[locale];
    const draft = 'Open ' + url;
    fireEvent.change(box, { target: { value: draft } });
    expect(screen.queryByRole('link', { name: labels.visit })).toBeNull();
    fireEvent.click(button(labels.continue));
    expect(screen.getByRole('dialog', { name: labels.review })).toBeTruthy();
    expect(screen.getByText(labels.draft)).toBeTruthy();
    expect(screen.getByText('https://shop.example.org')).toBeTruthy();
    expect(screen.getByText(url)).toBeTruthy();
    const link = screen.getByRole<HTMLAnchorElement>('link', { name: labels.visit });
    expect(link.href).toBe(url);
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
    expect(link.getAttribute('referrerpolicy')).toBe('no-referrer');
    link.addEventListener('click', (event) => event.preventDefault(), { once: true });
    fireEvent.click(link);
    fireEvent.click(button(labels.cancel));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(say).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(box.value).toBe(draft);
    expect(desk.kept.read().draft).toBe(draft);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(say).toHaveBeenCalledWith(draft);
  },
);

it.each(LOCALES)('reviews a requested homepage before opening a remote tab in %s', (locale) => {
  const labels = words[locale];
  const { calls, update } = renderOnDesk(<Shell />, { items: [] }, {}, locale);
  const box = screen.getByRole('textbox', { name: thread[locale].box.label });
  fireEvent.change(box, { target: { value: 'Open Naver' } });
  fireEvent.click(button(labels.remote.control));
  expect(screen.getByText('https://www.naver.com')).toBeTruthy();
  expect(screen.getByText(labels.draft)).toBeTruthy();
  fireEvent.click(button(labels.cancel));
  fireEvent.change(box, { target: { value: '' } });
  update({ items: [mine('Open Naver')] });
  fireEvent.click(button(labels.remote.control));
  expect(screen.getByText('https://www.naver.com')).toBeTruthy();
  expect(screen.queryByText(labels.draft)).toBeNull();
  expect(calls).toEqual([]);
});

it.each(LOCALES)('offers a fixed public search only for a sent request in %s', (locale) => {
  const labels = words[locale];
  const text = 'Search Naver for today’s fortune, especially my love life';
  const { calls, update } = renderOnDesk(<Shell />, { items: [item(1, { text })] }, {}, locale);
  const box = screen.getByRole('textbox', { name: thread[locale].box.label });
  fireEvent.change(box, { target: { value: text } });
  expect(screen.queryByRole('link', { name: labels.reading })).toBeNull();
  update({ items: [item(1, { who: 'person', cause: 'look', text })] });
  expect(screen.queryByRole('link', { name: labels.reading })).toBeNull();
  update({ items: [mine(text)] });
  const link = screen.getByRole<HTMLAnchorElement>('link', { name: labels.reading });
  expect(link.href).toBe(
    'https://search.naver.com/search.naver?query=%EC%98%A4%EB%8A%98%EC%9D%98+%EC%9A%B4%EC%84%B8',
  );
  expect(link.target).toBe('_blank');
  expect(link.rel).toBe('noopener noreferrer');
  expect(link.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(button(labels.remote.readingStart)).toBeTruthy();
  expect(screen.queryByRole('button', { name: labels.continue })).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(calls).toEqual([]);
});

it.each(LOCALES)('opens the fixed reading from the reply exactly once in %s', async (locale) => {
  const labels = words[locale];
  const request = mine('Search Naver for my daily fortune and love life. Born 1980-03-04.');
  const reply = item(2, { turn: 't', cards: [{ kind: 'reading', focus: 'love' }] });
  const { calls, update } = renderOnDesk(
    <Shell />,
    { items: [request, reply] },
    { 'POST /remote-browser': () => ({ status: 'limit' }) },
    locale,
  );
  const launch = () => button(labels.remote.readingStart);
  expect(launch()).toBeTruthy();
  expect(screen.getAllByRole('link', { name: labels.reading })).toHaveLength(1);
  expect(screen.queryByRole('button', { name: labels.remote.control })).toBeNull();
  expect(calls).toEqual([]);
  update({ items: [reply] });
  expect(launch()).toBeTruthy();
  expect(calls).toEqual([]);
  await act(async () => fireEvent.click(launch()));
  expect(calls).toHaveLength(1);
  expect(calls[0]?.body).toEqual({
    action: 'start',
    network: 'web',
    control: expect.any(String),
    url: 'https://search.naver.com/search.naver?query=%EC%98%A4%EB%8A%98%EC%9D%98+%EC%9A%B4%EC%84%B8',
  });
  expect(screen.getByRole('alert').textContent).toContain(labels.remote.limit);
});

it('only offers a single explicit user destination, never a model-supplied destination', () => {
  const { update } = renderOnDesk(<Shell />, { items: [item(1, { text: url })] });
  const absent = () => expect(screen.queryByRole('button', { name: t.continue })).toBeNull();
  absent();
  for (const text of [
    'https://auth.example.org/oauth/callback',
    'https://example.org/auth/login?token=secret',
    'http://shop.example.org/login',
    'https://private.internal/login',
    'https://127.0.0.1/',
    'https://test@example.org/login',
    'https://shop.example.org:8080/login',
    url + '?token=secret',
    url + '#key',
    url + '?redirect=https://example.net',
    url + '/abcdefghijklmnopqrstuvwxyz123456789',
    url + '/%252Ftoken',
    url + ' https://other.example.org',
    'https://shop.example.org/login?client=abcd%0a',
    'https://shop.example.org/delete',
    'https://login.example.org/payment/confirm',
    'https://forms.example.org/form?code=123',
    'https://forms.example.org/forms/secret',
    'https://shop.example.org/checkout/%252Ftoken',
    'https://shop.example.org/login?password=word',
    'https://shop.example.org/../login',
  ]) {
    update({ items: [mine(text)] });
    absent();
  }
  const login = 'https://shop.example.org/login';
  update({ items: [mine('Sign in at ' + login)] });
  fireEvent.click(button(t.continue));
  expect(screen.getByRole('link', { name: t.visit }).getAttribute('href')).toBe(login);
  update({ items: [mine(url)] });
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(button(t.continue));
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  expect(screen.queryByRole('dialog')).toBeNull();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  fireEvent(document, new Event('visibilitychange'));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('uses the paired view address once, rejects mismatched sites and expires the dialog', () => {
  const browser = [view()];
  const address = 'https://shop.example.org/search?q=tea';
  const { update } = renderOnDesk(<Shell />, {
    items: [mine(address), item(2, { turn: 't' })],
    browser,
  });
  expect(screen.getByText(new RegExp(thread.en.browser.search))).toBeTruthy();
  fireEvent.click(button(t.continue));
  expect(screen.getByRole('link', { name: t.visit }).getAttribute('href')).toBe(address);
  update({ items: [item(2, { turn: 't' })], browser: [view({ site: 'other.example.org' })] });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: t.continue })).toBeNull();
  update({ browser: [view({ url })] });
  expect(screen.queryByRole('button', { name: t.continue })).toBeNull();
  update({ browser });
  fireEvent.click(button(t.continue));
  act(() => vi.advanceTimersByTime(5_000));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: t.continue })).toBeNull();
});

it('reviews only the current unsent address as a local visit, including sign-in and form sites', () => {
  const { calls } = renderOnDesk(<Shell />, { items: [] });
  const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: thread.en.box.label });
  for (const address of [
    'https://login.example.org/',
    'https://auth.example.org/login',
    'https://example.org/auth/login',
    'HTTPS://LOGIN.EXAMPLE.ORG/Sign-in',
    'https://shop.example.org/forms/contact',
    'https://checkout.example.org/start',
  ]) {
    fireEvent.change(box, { target: { value: address } });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(button(t.continue));
    expect(screen.getByRole('link', { name: t.visit }).getAttribute('href')).toBe(
      new URL(address).href,
    );
  }
  fireEvent.change(box, { target: { value: 'https://login.example.org/?token=secret' } });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: t.continue })).toBeNull();
  expect(calls).toEqual([]);
});

it('begins a long review at the origin without selecting a navigation or sending the draft', () => {
  const say = vi.fn();
  const { calls } = renderOnDesk(<Shell />, { items: [], say });
  const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: thread.en.box.label });
  const address = url + '/spearmint'.repeat(70);
  fireEvent.change(box, { target: { value: address } });
  const trigger = button(t.continue);
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog', { name: t.review });
  const origin = screen.getByText('https://shop.example.org');
  expect(document.activeElement).toBe(origin);
  fireEvent.keyDown(origin, { key: 'Enter' });
  expect(screen.getByRole('dialog')).toBe(dialog);
  fireEvent(dialog, new Event('cancel', { cancelable: true }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(box.value).toBe(address);
  expect(say).not.toHaveBeenCalled();
  expect(calls).toEqual([]);
});

it('announces visual sharing before send and shows the click on the original view', () => {
  const first = view({ action: 'open', clicked: { x: 0, y: 0 } });
  const second = view({ action: 'click' });
  renderOnDesk(<Shell />, {
    items: [item(2, { turn: 't' })],
    browser: [{ ...first, frames: [...first.frames, ...second.frames] }],
  });
  const labels = thread.en.browser;
  const box = screen.getByRole('textbox', { name: thread.en.box.label });
  expect(screen.queryByText(labels.vision)).toBeNull();
  fireEvent.change(box, { target: { value: 'Click the blue button on https://shop.example.org' } });
  expect(screen.getByText(labels.vision)).toBeTruthy();
  expect(screen.getByText(labels.click, { exact: false })).toBeTruthy();
  expect(screen.queryByLabelText(labels.clicked)).toBeNull();
  fireEvent.click(button(labels.previous));
  expect(screen.getByLabelText(labels.clicked)).toBeTruthy();
  fireEvent.click(button(labels.next));
  expect(screen.queryByLabelText(labels.clicked)).toBeNull();
});
