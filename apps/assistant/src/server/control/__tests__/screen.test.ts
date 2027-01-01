import { beforeEach, expect, it, vi } from 'vitest';

import { capture } from '../../../shared/__tests__/browser-capture';
import type { TRemoteAnswer } from '../../../shared/remote-browser';
import { stage } from '../../__tests__/stage';

const ask = vi.hoisted(() => vi.fn());
vi.mock('../../screen-model', () => ({ askScreen: ask }));
const route = 'POST /remote-browser';
const url = 'https://www.example.org/login';
const control = '55278b66-8e58-4b9a-a124-b986b02f5620';
const other = '55278b66-8e58-4b9a-a124-b986b02f5621';
const session = 'session-1';
const instruction = 'Which symbol is the menu?';
const point = { x: 0, y: 0 };
const advice = { status: 'advised', text: 'The menu is at the upper left.', point };
beforeEach(() => {
  ask.mockReset().mockResolvedValue(advice);
});

function setup() {
  const browser = {
    acquire: vi.fn(async () => 'tab-id'),
    view: vi.fn(async () => 'viewer'),
    close: vi.fn(async () => undefined),
    snapshot: vi.fn(async () => capture),
    click: vi.fn(
      async (
        _id: string,
        _capture: typeof capture,
        _point: typeof point,
        _current: () => Promise<boolean>,
      ) => true,
    ),
  };
  const auth = vi.fn(async () => true);
  const s = stage({ host: { remoteBrowser: browser, sessionCurrent: auth } });
  const send = async (action: string, fields: Record<string, unknown> = {}, who = session) =>
    (await s.request<TRemoteAnswer>(route, { body: { action, control, ...fields }, session: who }))
      .body;
  const start = async (key = control) =>
    expect(await send('start', { url, control: key })).toHaveProperty('viewer');
  const take = async (key = control) => {
    const result = await send('snapshot', { control: key });
    if (result.status !== 'captured') throw new Error('Expected a private snapshot');
    return result.frame;
  };
  return { s, browser, auth, send, start, take };
}

it('takes a private snapshot for the same login only after the viewer was issued', async () => {
  const { start, send, browser } = setup();
  expect(await send('snapshot')).toEqual({ status: 'closed' });
  await start();
  expect(await send('snapshot', {}, 'another-login')).toEqual({ status: 'closed' });
  expect(await send('snapshot', { control: other })).toEqual({ status: 'closed' });
  expect(await send('snapshot')).toEqual({
    status: 'captured',
    frame: expect.stringMatching(/^[0-9a-f-]{36}$/u),
    capture,
  });
  expect(browser.snapshot).toHaveBeenCalledExactlyOnceWith('tab-id');
  expect(browser.click).not.toHaveBeenCalled();
});

function gate<T>() {
  let open!: (value: T) => void;
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const held = new Promise<T>((resolve) => {
    open = resolve;
  });
  return {
    entered,
    open,
    wait: () => {
      enter();
      return held;
    },
  };
}

it('only shares one exact reviewed frame, then waits for human confirmation of that exact proposal', async () => {
  const { s, start, take, send, browser } = setup();
  await start();
  const frame = await take();
  expect(ask).not.toHaveBeenCalled();
  expect(await send('click', { frame })).toEqual({ status: 'stale' });
  expect(await send('assist', { frame, instruction }, 'another-login')).toEqual({
    status: 'closed',
  });
  expect(await send('assist', { frame, instruction, control: other })).toEqual({
    status: 'closed',
  });
  expect(await send('assist', { frame, instruction })).toEqual(advice);
  expect(ask).toHaveBeenCalledExactlyOnceWith(
    s.core,
    s.host,
    capture,
    instruction,
    expect.any(Function),
  );
  expect(await send('assist', { frame, instruction })).toEqual({ status: 'stale' });
  expect(await send('click', { frame }, 'another-login')).toEqual({ status: 'closed' });
  expect(await send('click', { frame, control: other })).toEqual({ status: 'closed' });
  expect(browser.click).not.toHaveBeenCalled();
  expect(await send('click', { frame })).toEqual({ status: 'clicked' });
  expect(browser.click).toHaveBeenCalledExactlyOnceWith(
    'tab-id',
    capture,
    point,
    expect.any(Function),
    expect.any(Function),
  );
  expect(browser.click.mock.calls[0]?.[1]).toBe(capture);
  expect(await send('click', { frame })).toEqual({ status: 'stale' });
  expect(browser.click).toHaveBeenCalledTimes(1);
  const records = s.sql
    .all("SELECT name FROM sqlite_master WHERE type='table'")
    .map(({ name }) => s.sql.all('SELECT * FROM ' + String(name)));
  const visible = JSON.stringify([
    records,
    s.world.logs,
    await s.request('GET /start'),
    await s.request('GET /export'),
  ]);
  for (const secret of [frame, capture.jpeg, instruction, advice.text])
    expect(visible).not.toContain(secret);
});

it('denies any client supplied pixels, point, provider id, invalid command or extra fields', async () => {
  const { s, start, take, send, browser } = setup();
  await start();
  const frame = await take();
  for (const extra of [
    { action: 'snapshot', id: 'tab-id' },
    { action: 'assist', frame, instruction, capture },
    { action: 'assist', frame, instruction: ' '.repeat(2) },
    { action: 'assist', frame, instruction: 'x'.repeat(501) },
    { action: 'assist', frame: 0, instruction },
    { action: 'click', frame, point },
    { action: 'click', frame, x: 0, y: 0 },
    { action: 'click', frame: 'anything' },
    { action: 'type', text: 'private' },
  ])
    expect((await s.request(route, { body: { ...extra, control } })).status).toBe(400);
  expect(ask).not.toHaveBeenCalled();
  expect(browser.click).not.toHaveBeenCalled();
  expect(await send('assist', { frame, instruction: 'a'.repeat(500) })).toEqual(advice);
});

it('revokes the previous image and proposal when a new snapshot is requested', async () => {
  const { start, take, send, browser } = setup();
  await start();
  const first = await take();
  const second = await take();
  expect(first).not.toBe(second);
  expect(await send('assist', { frame: first, instruction })).toEqual({ status: 'stale' });
  expect(await send('assist', { frame: second, instruction })).toEqual(advice);
  const third = await take();
  expect(await send('click', { frame: second })).toEqual({ status: 'stale' });
  expect(await send('click', { frame: third })).toEqual({ status: 'stale' });
  expect(browser.click).not.toHaveBeenCalled();
});

it.each([undefined, { x: 0, y: 1 }, { x: 0.5, y: 0 }, { x: -1, y: 0 }])(
  'does not authorize an absent or out-of-frame proposal %j',
  async (invalid) => {
    const { start, take, send, browser } = setup();
    await start();
    const frame = await take();
    ask.mockResolvedValueOnce({ ...advice, point: invalid });
    expect(await send('assist', { frame, instruction })).toEqual({
      status: 'advised',
      text: advice.text,
    });
    expect(await send('click', { frame })).toEqual({ status: 'stale' });
    expect(browser.click).not.toHaveBeenCalled();
  },
);

it('serializes all actions from capture to confirmation and ignores stale callbacks', async () => {
  const { start, send, take, browser } = setup();
  await start();
  const frame = await take();
  const pending = gate<typeof advice>();
  ask.mockImplementationOnce(pending.wait);
  const waiting = send('assist', { frame, instruction });
  await pending.entered;
  for (const [action, fields] of [
    ['snapshot', {}],
    ['assist', { frame, instruction }],
    ['click', { frame }],
  ] as const) {
    expect(await send(action, fields)).toEqual({ status: 'busy' });
  }
  pending.open(advice);
  expect(await waiting).toEqual(advice);
  expect(await ask.mock.calls[0]?.[4]()).toBe(false);
  const click = gate<boolean>();
  browser.click.mockImplementationOnce(click.wait);
  const pressed = send('click', { frame });
  await click.entered;
  expect(await send('click', { frame })).toEqual({ status: 'busy' });
  click.open(true);
  expect(await pressed).toEqual({ status: 'clicked' });
  expect(await browser.click.mock.calls[0]?.[3]()).toBe(false);
  expect(browser.click).toHaveBeenCalledTimes(1);
});

it('does not reissue after failed inference, ambiguous dispatch, or changed pixels', async () => {
  const { s, start, take, send, browser } = setup();
  await start();
  const frame = await take();
  ask.mockRejectedValueOnce(new Error(instruction));
  expect(await send('assist', { frame, instruction })).toEqual({ status: 'unavailable' });
  expect(await send('assist', { frame, instruction })).toEqual({ status: 'stale' });
  browser.click.mockRejectedValueOnce(new Error(capture.jpeg)).mockResolvedValueOnce(false);
  for (const status of ['unavailable', 'stale']) {
    const id = await take();
    await send('assist', { frame: id, instruction });
    expect(await send('click', { frame: id })).toEqual({ status });
    expect(await send('click', { frame: id })).toEqual({ status: 'stale' });
  }
  expect(browser.click).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(s.world.logs)).not.toContain(instruction);
  expect(JSON.stringify(s.world.logs)).not.toContain(capture.jpeg);
});

it('counts three model requests per lease and twelve per person per day across restarts', async () => {
  const { s, start, take, send } = setup();
  for (let i = 0; i < 6; i++) expect(s.core.takeToday('remoteScreenRequests', 6)).toBe(true);
  s.restart();
  await start();
  for (const key of [control, other]) {
    for (let i = 0; i < 4; i++) {
      const frame = await take(key);
      expect(await send('assist', { control: key, frame, instruction })).toEqual(
        i < 3 ? advice : { status: 'limit' },
      );
    }
    await send('stop', { control: key });
    s.restart();
    await start(key === control ? other : sessionThree);
  }
  const frame = await take(sessionThree);
  expect(await send('assist', { control: sessionThree, frame, instruction })).toEqual({
    status: 'limit',
  });
  expect(ask).toHaveBeenCalledTimes(6);
  expect(s.core.today('remoteScreenRequests')).toBe(12);
});

const sessionThree = '55278b66-8e58-4b9a-a124-b986b02f5622';

it('withholds a delayed snapshot after the session ends and after a change of owner', async () => {
  for (const change of ['logout', 'owner', 'deadline']) {
    const { s, start, browser, send } = setup();
    await start();
    const wait = gate<typeof capture>();
    browser.snapshot.mockImplementationOnce(wait.wait);
    const response = send('snapshot');
    await wait.entered;
    if (change === 'logout') s.person.sessionEnded(session);
    else if (change === 'owner') s.host.person = () => 'another';
    else s.world.now += 150000;
    wait.open(capture);
    expect(await response).toEqual({ status: 'closed' });
    await s.calm();
  }
});

it('rejects unvalidated bytes and a stale pending grant on replacement failure', async () => {
  const { start, take, send, browser } = setup();
  await start();
  const frame = await take();
  await send('assist', { frame, instruction });
  browser.snapshot.mockResolvedValueOnce({ ...capture, width: 999 });
  expect(await send('snapshot')).toEqual({ status: 'unavailable' });
  expect(await send('click', { frame })).toEqual({ status: 'stale' });
  expect(browser.click).not.toHaveBeenCalled();
});

it('discards a pending model result on stop even when another session has opened', async () => {
  const { start, send, take, browser } = setup();
  await start();
  const frame = await take();
  const wait = gate<typeof advice>();
  ask.mockImplementationOnce(wait.wait);
  const pending = send('assist', { frame, instruction });
  await wait.entered;
  await send('stop');
  browser.acquire.mockResolvedValueOnce('different-id');
  await start(other);
  const next = await take(other);
  expect(await ask.mock.calls[0]?.[4]()).toBe(false);
  wait.open(advice);
  expect(await pending).toEqual({ status: 'closed' });
  expect(await send('click', { frame, control: other })).toEqual({ status: 'stale' });
  expect(await send('assist', { frame: next, instruction, control: other })).toEqual(advice);
  expect(await send('click', { frame: next, control: other })).toEqual({ status: 'clicked' });
  expect(browser.click).toHaveBeenCalledExactlyOnceWith(
    'different-id',
    capture,
    point,
    expect.any(Function),
    expect.any(Function),
  );
});

it('rejects a click after a directory revocation during a fresh view comparison', async () => {
  const { s, start, send, take, browser, auth } = setup();
  await start();
  const frame = await take();
  await send('assist', { frame, instruction });
  const press = vi.fn();
  browser.click.mockImplementationOnce(async (_id, _capture, _point, current) => {
    auth.mockResolvedValue(false);
    if (!(await current())) return false;
    press();
    return true;
  });
  expect(await send('click', { frame })).toEqual({ status: 'closed' });
  expect(press).not.toHaveBeenCalled();
  await s.calm();
  expect(browser.close).toHaveBeenCalledExactlyOnceWith('tab-id');
});

it('does not let a restart resurrect a pending proposal even when the browser is still open', async () => {
  const { s, start, send, take, browser } = setup();
  await start();
  const frame = await take();
  await send('assist', { frame, instruction });
  s.restart();
  expect(await send('click', { frame })).toEqual({ status: 'closed' });
  expect(await send('assist', { frame, instruction })).toEqual({ status: 'closed' });
  expect(await send('snapshot')).toEqual({ status: 'closed' });
  expect(await send('stop')).toEqual({ status: 'closed' });
  expect(browser.close).toHaveBeenCalledExactlyOnceWith('tab-id');
  expect(browser.click).not.toHaveBeenCalled();
});
