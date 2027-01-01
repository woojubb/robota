import { estimateTokens, MAX_RUN_OUTPUT_TOKENS } from '@robota-sdk/agent-platform-robota/contract';
import { expect, it, vi } from 'vitest';

import { capture } from '../../../shared/__tests__/browser-capture';
import type { TRemoteAnswer } from '../../../shared/remote-browser';
import { readingDestination } from '../../../shared/requested-site';
import { stage } from '../../__tests__/stage';

const route = 'POST /remote-browser';
const control = '55278b66-8e58-4b9a-a124-b986b02f5620';
const session = 'owner';
const url = readingDestination('Search Naver for today’s fortune')?.href;
const ticket = '8991424d-0efe-4cdc-b562-ee1a90b33f01';
const next = '8991424d-0efe-4cdc-b562-ee1a90b33f02';
const last = '8991424d-0efe-4cdc-b562-ee1a90b33f03';
const read = { action: 'interpret', focus: 'love', locale: 'ko', ticket };
const text = 'The reading suggests asking before assuming.';
const result = { result: 'love', text };

async function setup(address = url) {
  const browser = {
    acquire: async () => 'tab',
    view: async () => 'viewer',
    close: vi.fn(async () => undefined),
    snapshot: vi.fn(async () => capture),
    click: vi.fn(async () => true),
    advance: vi.fn(async (): Promise<'moved'> => 'moved'),
  };
  const auth = vi.fn(async () => true);
  const s = stage({ host: { remoteBrowser: browser, sessionCurrent: auth } });
  const send = async (fields: Record<string, unknown>, who = session) =>
    (await s.request<TRemoteAnswer>(route, { body: { control, ...fields }, session: who })).body;
  const put = vi.spyOn(s.host.platform, 'putRun');
  s.platform.state.script = () => [{ output: JSON.stringify(result) }];
  expect(await send({ action: 'start', url: address })).toHaveProperty('viewer');
  return { s, send, browser, auth, put };
}

it.each([
  ['love', 'ko', 'Korean'],
  ['daily', 'en', 'English'],
])(
  'interprets just the selected %s result from a fresh frame in %s',
  async (focus, locale, language) => {
    const { s, send, browser, put } = await setup();
    s.platform.state.script = () => [{ output: JSON.stringify({ result: focus, text }) }];
    expect(await send({ ...read, focus, locale })).toEqual({ status: 'interpreted', text });
    expect(browser.snapshot).toHaveBeenCalledExactlyOnceWith('tab');
    expect(browser.click).not.toHaveBeenCalled();
    expect(browser.advance).not.toHaveBeenCalled();
    expect(put).toHaveBeenCalledTimes(1);
    const [, body] = put.mock.calls[0];
    expect(body.request).toEqual({
      input: expect.stringContaining(focus),
      instructions: expect.stringContaining(language),
      visualInput: capture,
      maxModelCalls: 1,
      maxOutputTokens: MAX_RUN_OUTPUT_TOKENS,
    });
    expect(s.world.reserved).toEqual([
      {
        run: put.mock.calls[0][0],
        lane: 'asked',
        searches: 0,
        units: estimateTokens(JSON.stringify(body.request)) + MAX_RUN_OUTPUT_TOKENS,
      },
    ]);
    const persisted = s.sql
      .all("SELECT name FROM sqlite_master WHERE type='table'")
      .map(({ name }) => s.sql.all('SELECT * FROM ' + String(name)));
    const visible = JSON.stringify([persisted, s.world.logs, await s.request('GET /export')]);
    for (const secret of [text, capture.jpeg, url]) expect(visible).not.toContain(secret);
  },
);

it.each([
  [{ result: 'none' }, 'noResult'],
  [{ result: 'daily', text }, 'noResult'],
  [{ ...result, x: 0, y: 0 }, 'unavailable'],
  [{ ...result, text: '  ' }, 'unavailable'],
  [{ ...result, text: 'DOB 2025-01-03' }, 'unavailable'],
  [{ result: 'none', text }, 'unavailable'],
  [text, 'unavailable'],
] as const)('does not present unsupported output %j as a reading', async (answer, status) => {
  const { s, send, browser } = await setup();
  s.platform.state.script = () => [{ output: JSON.stringify(answer) }];
  expect(await send(read)).toEqual(
    status === 'unavailable' ? { status, reason: 'rejected' } : { status },
  );
  expect(browser.click).not.toHaveBeenCalled();
});

it.each([
  [{ fail: 'failed', reason: 'agent.run/output-limit' }, 'incomplete'],
  [{ output: JSON.stringify(result), cut: true }, 'incomplete'],
  [{ fail: 'unavailable', reason: 'private-provider-detail' }, 'model'],
] as const)(
  'reports a bounded reason for %j without a second capture or call',
  async (response, reason) => {
    const { s, send, browser, put } = await setup();
    s.platform.state.script = () => [response];
    expect(await send(read)).toEqual({ status: 'unavailable', reason });
    expect(await send(read)).toEqual({ status: 'stale' });
    expect(browser.snapshot).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(s.world.logs)).not.toContain('private-provider-detail');
  },
);

it('refuses unreviewed destinations, other logins and arbitrary inputs before capture', async () => {
  for (const address of ['https://example.org/', url + '&page=2']) {
    const other = await setup(address);
    expect(await other.send(read)).toEqual({ status: 'closed' });
    expect(other.browser.snapshot).not.toHaveBeenCalled();
  }
  const { s, send, browser } = await setup();
  expect(await send(read, 'other')).toEqual({ status: 'closed' });
  for (const extra of [
    { locale: 'fr' },
    { focus: 'other' },
    { ticket: undefined },
    { ticket: 'bad' },
    { instruction: 'click' },
    { capture },
  ])
    expect((await s.request(route, { body: { control, ...read, ...extra }, session })).status).toBe(
      400,
    );
  expect(browser.snapshot).not.toHaveBeenCalled();
});

it('allows exactly one capture per decision, including a lost reply or capture failure', async () => {
  const { send, browser, put } = await setup();
  expect(await send(read)).toEqual({ status: 'interpreted', text });
  expect(await send(read)).toEqual({ status: 'stale' });
  expect(await send({ ...read, focus: 'daily' })).toEqual({ status: 'stale' });
  browser.snapshot.mockRejectedValueOnce(new Error('offline'));
  expect(await send({ ...read, ticket: next })).toEqual({ status: 'unavailable' });
  expect(await send({ ...read, ticket: next })).toEqual({ status: 'stale' });
  expect(await send(read)).toEqual({ status: 'stale' });
  expect(browser.snapshot).toHaveBeenCalledTimes(2);
  expect(put).toHaveBeenCalledTimes(1);
  expect(await send({ ...read, ticket: last })).toEqual({ status: 'interpreted', text });
  expect(browser.snapshot).toHaveBeenCalledTimes(3);
  expect(put).toHaveBeenCalledTimes(2);
});

it('does not send pixels after logout during capture', async () => {
  const { send, browser, auth, put } = await setup();
  browser.snapshot.mockImplementationOnce(async () => {
    auth.mockResolvedValue(false);
    return capture;
  });
  expect(await send(read)).toEqual({ status: 'closed' });
  expect(put).not.toHaveBeenCalled();
});

it('serializes with other screen work and discards a late model response after stop', async () => {
  const { s, send, browser } = await setup();
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const submit = s.host.platform.putRun.bind(s.host.platform);
  s.host.platform.putRun = async (...args) => {
    enter();
    await held;
    return submit(...args);
  };
  const pending = send(read);
  await entered;
  expect(await send(read)).toEqual({ status: 'stale' });
  expect(await send({ ...read, ticket: next })).toEqual({ status: 'busy' });
  expect(await send({ ...read, ticket: next })).toEqual({ status: 'stale' });
  expect(await send({ action: 'snapshot' })).toEqual({ status: 'busy' });
  expect(await send({ action: 'stop' })).toEqual({ status: 'closed' });
  release();
  expect(await pending).toEqual({ status: 'closed' });
  expect(browser.snapshot).toHaveBeenCalledTimes(1);
});

it('shares the screen allowance and consumes earlier click proposals', async () => {
  const { s, send, browser, put } = await setup();
  const shot = await send({ action: 'snapshot' });
  if (shot.status !== 'captured') throw new Error('Missing frame');
  s.platform.state.script = () => [{ output: JSON.stringify({ text: 'link', x: 0, y: 0 }) }];
  expect(
    await send({ action: 'assist', frame: shot.frame, instruction: 'Find link' }),
  ).toHaveProperty('point');
  s.platform.state.script = () => [{ output: '{"result":"none"}' }];
  expect(await send(read)).toEqual({ status: 'noResult' });
  expect(await send({ action: 'click', frame: shot.frame })).toEqual({ status: 'stale' });
  expect(await send({ ...read, ticket: next })).toEqual({ status: 'noResult' });
  expect(await send({ ...read, ticket: last })).toEqual({ status: 'limit' });
  expect(s.core.today('remoteScreenRequests')).toBe(3);
  expect(put).toHaveBeenCalledTimes(3);
  expect(browser.snapshot).toHaveBeenCalledTimes(3);
  expect(browser.click).not.toHaveBeenCalled();
});

it('declines before capturing an unnecessary frame when the daily allowance is gone', async () => {
  const { s, send, browser, put } = await setup();
  for (let i = 0; i < 12; i++) s.core.takeToday('remoteScreenRequests', 12);
  expect(await send(read)).toEqual({ status: 'limit' });
  expect(browser.snapshot).not.toHaveBeenCalled();
  expect(put).not.toHaveBeenCalled();
});
