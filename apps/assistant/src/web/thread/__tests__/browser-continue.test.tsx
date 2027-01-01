// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { capture } from '../../../shared/__tests__/browser-capture';
import { LOCALES, type IBrowserFrame } from '../../../shared/contract';
import type { TReadingSelection } from '../../../shared/remote-browser';
import { standInBrowser } from '../../app/__tests__/browser';
import { item, profile } from '../../app/__tests__/person';
import { Shell } from '../../app/Shell';
import { fill } from '../../app/words';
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

const date = item(3, { turn: 'date', who: 'person', cause: 'said', text: '2000-02-29' });
const reply = item(4, { turn: 'date', cards: [{ kind: 'reading', focus: 'daily', datePos: 3 }] });
const follow = item(5, { turn: 'again', who: 'person', cause: 'said', text: 'Please do it' });
const last = item(6, { turn: 'again', cards: [{ kind: 'reading', focus: 'daily', datePos: 3 }] });
const viewer =
  'https://live.browser.run/ui/view?wss=live.browser.run/api/devtools/browser/a/page/b?jwt=example';
const open = { status: 'open', viewer, remainingMs: 100_000 } as const;
const offer = () => screen.queryByText(/2000-02-29/, { selector: 'button' });

it.each(LOCALES)(
  'previews the time range and sends only the chosen gender and card references in %s',
  async (locale) => {
    vi.setSystemTime(new Date(last.at));
    const labels = words[locale].remote;
    const timed = {
      ...date,
      text: '2000\ub144 2\uc6d4 29\uc77c\uc0dd \uc624\ud6c4 1\uc2dc 5\ubd84',
    };
    const { calls } = renderOnDesk(
      <Shell />,
      { items: [timed, reply, follow, last] },
      { 'POST /remote-browser': () => ({ ...open, prefill: 'filled' }) },
      locale,
    );
    const summary = screen.getByText(
      fill(labels.birthPreview, { date: date.text, time: '11:30–13:29' }),
    );
    for (const name of [labels.male, labels.female]) {
      const described = button(name).getAttribute('aria-describedby');
      expect(described).toContain(summary.id);
      expect(described).toContain(screen.getByText(labels.selectNotice).id);
    }
    expect(button(labels.manualDate)).toBeTruthy();
    expect(offer()).toBeNull();
    expect(calls).toEqual([]);
    await act(async () => fireEvent.click(button(labels.male)));
    expect(calls.map((call) => call.body)).toEqual([
      {
        action: 'start',
        readingAt: last.pos,
        readingId: last.id,
        readingGender: 'male',
        control: expect.any(String),
        network: 'web',
        url: 'https://search.naver.com/search.naver?query=%EC%98%A4%EB%8A%98%EC%9D%98+%EC%9A%B4%EC%84%B8',
      },
    ]);
    expect(screen.getByText(labels.dateSelected)).toBeTruthy();
  },
);

it('honors an explicit gender, including the time range that crosses midnight', async () => {
  vi.setSystemTime(new Date(reply.at));
  const timed = {
    ...date,
    text: '2000\ub144 2\uc6d4 29\uc77c\uc0dd \uc624\ud6c4 11\uc2dc 45\ubd84 \uc5ec\uc131',
  };
  const { calls } = renderOnDesk(
    <Shell />,
    { items: [timed, reply] },
    { 'POST /remote-browser': () => ({ ...open, prefill: 'filled' }) },
  );
  expect(screen.getByText(/23:30–01:29/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: t.remote.male })).toBeNull();
  await act(async () => fireEvent.click(button(t.remote.female)));
  expect(calls[0]?.body).toMatchObject({ readingGender: 'female', readingId: reply.id });
});

it.each(LOCALES)('only selects a visible date on a single explicit click in %s', async (locale) => {
  vi.setSystemTime(new Date(last.at));
  const labels = words[locale].remote;
  const items = [date, reply, follow, last];
  const { calls, update } = renderOnDesk(
    <Shell />,
    { items },
    {
      'POST /remote-browser': ({ body }) =>
        (body as { action: string }).action === 'start'
          ? { ...open, prefill: 'filled' }
          : { status: 'closed' },
    },
    locale,
  );
  const select = button(fill(labels.selectDate, { date: date.text }));
  expect(
    screen.getByText(fill(labels.birthPreview, { date: date.text, time: labels.unknownTime })),
  ).toBeTruthy();
  expect(button(labels.male)).toBeTruthy();
  expect(button(labels.female)).toBeTruthy();
  expect(select.getAttribute('aria-describedby')).toContain(
    screen.getByText(labels.selectNotice).id,
  );
  expect(select.getAttribute('aria-describedby')).toContain(
    screen.getAllByText(labels.readingNotice).at(-1)?.id,
  );
  expect(button(labels.manualDate)).toBeTruthy();
  expect(calls).toEqual([]);
  await act(async () => {
    fireEvent.click(select);
    fireEvent.click(select);
  });
  expect(calls).toHaveLength(1);
  expect(calls[0]?.body).toEqual({
    action: 'start',
    readingAt: last.pos,
    readingId: last.id,
    control: expect.any(String),
    network: 'web',
    url: 'https://search.naver.com/search.naver?query=%EC%98%A4%EB%8A%98%EC%9D%98+%EC%9A%B4%EC%84%B8',
  });
  expect(screen.getByText(labels.dateSelected)).toBeTruthy();
  expect(screen.getByText(labels.readingShare)).toBeTruthy();
  expect(button(labels.readDaily)).toBeTruthy();
  expect(location.href).not.toContain(date.text);
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(date.text);
  update({ items: items.slice(1) });
  expect(offer()).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(calls[1]?.body).toEqual({
    action: 'stop',
    control: (calls[0]?.body as { control: string }).control,
  });
  update({ items });
  expect(offer()).toBeTruthy();
  expect(calls).toHaveLength(2);
});

it('offers only a recent person date until a newer message, deletion or expiry', () => {
  vi.setSystemTime(new Date(reply.at));
  const { calls, update } = renderOnDesk(<Shell />, { items: [date, reply] });
  expect(offer()).toBeTruthy();
  for (const items of [
    [reply],
    [{ ...date, who: 'assistant' as const }, reply],
    [{ ...date, who: 'gone' as const }, reply],
    [{ ...date, cause: 'look' as const }, reply],
    [{ ...date, text: 'Remind me on 2000-02-29' }, reply],
    [{ ...date, text: '2099-02-04' }, reply],
    [date, reply, follow],
  ]) {
    update({ items });
    expect(screen.queryByText(t.remote.selectNotice)).toBeNull();
    expect(button(t.remote.readingStart)).toBeTruthy();
  }
  update({ items: [date, reply] });
  expect(offer()).toBeTruthy();
  act(() => vi.advanceTimersByTime(29 * 60_000));
  expect(offer()).toBeNull();
  expect(screen.queryByRole('button', { name: t.remote.male })).toBeNull();
  expect(screen.queryByRole('button', { name: t.remote.female })).toBeNull();
  expect(calls).toEqual([]);
});

for (const locale of LOCALES)
  it.each([
    ['loading', 'dateLoading'],
    ['changed', 'dateChanged'],
    ['unconfirmed', 'dateUnconfirmed'],
    ['unavailable', 'dateUnavailable'],
    ['manual', 'dateManual'],
    [undefined, 'dateManual'],
    ['constructor', 'dateManual'],
  ] as const)(
    `explains %s in ${locale} without replaying the date selection or sharing a screen`,
    async (prefill, message) => {
      vi.setSystemTime(new Date(reply.at));
      const labels = words[locale].remote;
      const { calls } = renderOnDesk(
        <Shell />,
        { items: [date, reply] },
        {
          'POST /remote-browser': ({ body }) =>
            (body as { action: string }).action === 'start'
              ? { ...open, ...(prefill ? { prefill: prefill as TReadingSelection } : {}) }
              : { status: 'closed' },
        },
        locale,
      );
      await act(async () => fireEvent.click(button(fill(labels.selectDate, { date: date.text }))));
      if (prefill !== 'unconfirmed') expect(screen.queryByText(labels.dateUnconfirmed)).toBeNull();
      expect(screen.getByText(labels[message])).toBeTruthy();
      expect(screen.queryByText(labels.dateSelected)).toBeNull();
      fireEvent.load(screen.getByTitle(labels.viewer));
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(calls).toHaveLength(1);
      await act(async () => fireEvent.click(button(labels.end)));
      await act(async () => fireEvent.click(button(labels.manualDate)));
      expect(calls).toHaveLength(3);
      expect(calls[2]?.body).not.toHaveProperty('readingAt');
      expect(calls[2]?.body).not.toHaveProperty('readingId');
      expect(screen.queryByText(labels[message])).toBeNull();
      expect(screen.queryByText(labels.dateSelected)).toBeNull();
    },
  );

it('retires the date offer when the server no longer recognizes the reference', async () => {
  vi.setSystemTime(new Date(reply.at));
  const { calls } = renderOnDesk(
    <Shell />,
    { items: [date, reply] },
    {
      'POST /remote-browser': () => ({ status: 'closed' }),
    },
  );
  await act(async () => fireEvent.click(button(fill(t.remote.selectDate, { date: date.text }))));
  expect(screen.getByRole('alert').textContent).toBe(t.remote.dateExpired);
  fireEvent.click(button(t.remote.close));
  expect(offer()).toBeNull();
  expect(button(t.remote.readingStart)).toBeTruthy();
  expect(calls).toHaveLength(1);
});
