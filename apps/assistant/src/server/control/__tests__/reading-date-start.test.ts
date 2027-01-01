import { expect, it, vi } from 'vitest';
import type { TReadingSelection } from '../../../shared/remote-browser';
import { readingURL, READING_CONTEXT_MS } from '../../../shared/requested-site';
import type { IStart } from '../../../shared/contract';
import ko from '../../agent/__fixtures__/requested-site.json';
import { stage } from '../../__tests__/stage';

const url = readingURL().href;
const control = '55278b66-8e58-4b9a-a124-b986b02f5620';
const second = '55278b66-8e58-4b9a-a124-b986b02f5621';
const route = 'POST /remote-browser';

async function setup(dateDelayMs = 0, replyText = ko.date) {
  const current = vi.fn(async () => true);
  const browser = {
    acquire: vi.fn(async () => 'tab'),
    view: vi.fn(async () => 'viewer'),
    snapshot: vi.fn(),
    click: vi.fn(),
    close: vi.fn(async () => undefined),
    fillReadingDate: vi.fn(
      async (
        _tab: string,
        _date: string,
        check: () => Promise<boolean>,
        active: () => boolean,
      ): Promise<TReadingSelection> => ((await check()) && active() ? 'filled' : 'manual'),
    ),
  };
  const s = stage({ host: { remoteBrowser: browser, sessionCurrent: current } });
  s.host.platform.remoteBrowserNetwork = async () => ({ network: 'application' });
  const send = async (id: string, text: string) => {
    await s.request('POST /messages', {
      body: { id, text, at: new Date(s.world.now).toISOString() },
    });
    await s.calm();
  };
  await send('message-1', ko.check);
  s.world.now += dateDelayMs;
  await send('message-2', replyText);
  await send('message-3', ko.delegate);
  const { items } = (await s.request<IStart>('GET /start')).body;
  const reply = items.at(-1)!;
  const datePos = items.find((i) => i.text === replyText)!.pos;
  const manual = { action: 'start', network: 'web', control, url };
  const start = { ...manual, readingAt: reply.pos, readingId: reply.id };
  const open = (body: unknown = start) => s.request(route, { body });
  return { s, browser, current, manual, start, datePos, open, send };
}

it('fills a reviewed date exactly once with no extra model or search and no date in the URL or receipt', async () => {
  const { s, browser, start, open } = await setup();
  expect(s.world.reserved).toEqual([]);
  expect(browser.acquire).not.toHaveBeenCalled();
  expect(await open()).toMatchObject({ status: 200, body: { status: 'open', prefill: 'filled' } });
  expect(browser.fillReadingDate).toHaveBeenCalledExactlyOnceWith(
    'tab',
    '2000-02-29',
    expect.any(Function),
    expect.any(Function),
  );
  expect(browser.view).toHaveBeenCalledExactlyOnceWith('tab', readingURL());
  expect(
    JSON.stringify([start, s.world.logs, s.sql.all('SELECT * FROM remote_tab')]),
  ).not.toContain('2000');
  await s.request(route, { body: { action: 'stop', control } });
  expect((await open()).body).toEqual({ status: 'closed' });
  s.restart();
  expect((await open()).body).toEqual({ status: 'closed' });
  expect(browser.fillReadingDate).toHaveBeenCalledTimes(1);
});

it('renews only the public topic when a retry follows an expired request and a recent date', async () => {
  const minute = 60_000;
  const { s, browser, open, send, start, datePos } = await setup(21 * minute);
  const items = async () => (await s.request<IStart>('GET /start')).body.items;
  expect((await items()).at(-1)?.cards).toEqual([{ kind: 'reading', focus: 'daily', datePos }]);
  s.world.now += 10 * minute;
  await send('message-4', ko.thisTime);
  expect((await items()).at(-1)?.cards).toEqual([{ kind: 'reading', focus: 'daily' }]);
  expect((await open()).body).toEqual({ status: 'closed' });

  await send('message-5', '1999-12-01');
  const renewed = await items();
  const offer = renewed.at(-1)!;
  expect(offer.cards).toEqual([{ kind: 'reading', focus: 'daily', datePos: renewed.at(-2)?.pos }]);
  expect(s.world.reserved).toEqual([]);
  expect(browser.acquire).not.toHaveBeenCalled();
  const next = { ...start, control: second, readingAt: offer.pos, readingId: offer.id };
  expect((await open(next)).body).toMatchObject({ status: 'open', prefill: 'filled' });
  expect((await open(next)).body).toEqual({ status: 'closed' });
  expect(browser.fillReadingDate).toHaveBeenCalledExactlyOnceWith(
    'tab',
    '1999-12-01',
    expect.any(Function),
    expect.any(Function),
  );
});

it('binds a reviewed choice to the new reply and shares only its range with the picker', async () => {
  const { s, browser, start, open } = await setup(0, ko.born);
  expect(s.platform.state.requests).toBe(0);
  expect(browser.acquire).not.toHaveBeenCalled();
  const body = { ...start, readingGender: 'male' };
  for (const fields of [
    { readingGender: 'unknown' },
    { readingGender: null },
    { readingId: undefined },
    { slot: 1 },
    { time: '13:05' },
    { date: '2000-02-29' },
  ])
    expect((await open({ ...body, ...fields })).status).toBe(400);
  const result = await open(body);
  expect(result.body).toMatchObject({ status: 'open', prefill: 'filled' });
  expect(browser.fillReadingDate).toHaveBeenCalledExactlyOnceWith(
    'tab',
    '2000-02-29',
    expect.any(Function),
    expect.any(Function),
    { gender: 'male', slot: 6 },
  );
  expect((await open(body)).body).toEqual({ status: 'closed' });
  expect(
    JSON.stringify([result.body, s.world.logs, s.sql.all('SELECT * FROM remote_tab')]),
  ).not.toMatch(/2000-02|13:05|male/u);
});

it('rejects a supplied gender mismatch before opening and accepts the bound choice', async () => {
  const { browser, start, open } = await setup(0, ko.withGender);
  expect((await open({ ...start, readingGender: 'male' })).body).toEqual({ status: 'closed' });
  expect(browser.acquire).not.toHaveBeenCalled();
  expect((await open({ ...start, control: second, readingGender: 'female' })).body).toMatchObject({
    status: 'open',
    prefill: 'filled',
  });
  expect(browser.fillReadingDate).toHaveBeenCalledExactlyOnceWith(
    'tab',
    '2000-02-29',
    expect.any(Function),
    expect.any(Function),
    { gender: 'female', slot: 7 },
  );
});

it('retains ordinary manual tabs and refuses raw values, redirected targets and guessed references', async () => {
  const { browser, manual, start, open, datePos } = await setup();
  for (const fields of [
    { url: 'https://example.com/' },
    { url: url + '&extra=true' },
    { date: '2000-01-01' },
    { readingAt: 0 },
    { readingId: undefined },
    { network: undefined },
  ])
    expect((await open({ ...start, ...fields })).status).toBe(400);
  expect((await open({ ...start, readingAt: datePos })).body).toEqual({ status: 'closed' });
  expect((await open({ ...start, control: second, readingId: 'other-card' })).body).toEqual({
    status: 'closed',
  });
  expect(browser.acquire).not.toHaveBeenCalled();
  expect(
    (await open({ ...manual, control: '55278b66-8e58-4b9a-a124-b986b02f5622' })).body,
  ).not.toHaveProperty('prefill');
  expect(browser.fillReadingDate).not.toHaveBeenCalled();
});

it.each(['hush', 'delete', 'change', 'expiry', 'logout'])(
  'aborts before sharing if %s intervenes while opening',
  async (reason) => {
    const { s, browser, current, datePos, open, send } = await setup();
    browser.view.mockImplementationOnce(async () => {
      if (reason === 'hush') s.ports.thread.hush('all');
      if (reason === 'delete') s.ports.thread.remove([datePos]);
      if (reason === 'change') await send('message-4', '1999-01-01');
      if (reason === 'expiry') s.world.now += READING_CONTEXT_MS;
      if (reason === 'logout') current.mockResolvedValue(false);
      return 'viewer';
    });
    expect((await open()).body).toEqual({ status: 'closed' });
    expect(browser.close).toHaveBeenCalledOnce();
    expect(browser.fillReadingDate).not.toHaveBeenCalled();
  },
);

it.each(['manual', 'loading', 'changed', 'unconfirmed', 'unavailable'] as const)(
  'keeps the viewer usable and reports %s without retrying selection',
  async (outcome) => {
    const { browser, open } = await setup();
    browser.fillReadingDate.mockResolvedValueOnce(outcome);
    expect((await open()).body).toMatchObject({
      status: 'open',
      viewer: 'viewer',
      prefill: outcome,
    });
    expect(browser.fillReadingDate).toHaveBeenCalledOnce();
  },
);

it.each([
  true,
  false,
  undefined,
  'private diagnostic',
  { result: 'filled', text: 'private diagnostic' },
])('falls back to manual entry for unrecognized or legacy outcomes (%j)', async (outcome) => {
  const { s, browser, open } = await setup();
  browser.fillReadingDate.mockResolvedValueOnce(outcome as TReadingSelection);
  const { body } = await open();
  expect(body).toMatchObject({ status: 'open', viewer: 'viewer', prefill: 'manual' });
  expect(JSON.stringify([body, s.world.logs])).not.toContain('private diagnostic');
  expect(browser.fillReadingDate).toHaveBeenCalledOnce();
});

it('does not hand out a viewer or allow a late selection after stop', async () => {
  const { s, browser, open } = await setup();
  browser.fillReadingDate.mockImplementationOnce(async (_id, _date, check, active) => {
    await s.request(route, { body: { action: 'stop', control } });
    expect(await check()).toBe(false);
    expect(active()).toBe(false);
    return 'filled';
  });
  expect((await open()).body).toEqual({ status: 'closed' });
  expect(browser.fillReadingDate).toHaveBeenCalledOnce();
});
