import { expect, it, vi } from 'vitest';

import { stage } from '../../__tests__/stage';

const route = 'POST /remote-browser';
const url = 'https://www.example.org/login';
const control = '55278b66-8e58-4b9a-a124-b986b02f5620';
const other = '55278b66-8e58-4b9a-a124-b986b02f5621';
const third = '55278b66-8e58-4b9a-a124-b986b02f5622';
const viewer = 'signed-viewer-value';
const session = 'session-1';

function setup() {
  const browser = {
    acquire: vi.fn(async () => 'opaque-id'),
    view: vi.fn(async () => viewer),
    snapshot: vi.fn(),
    click: vi.fn(),
    close: vi.fn(async (): Promise<void> => {}),
  };
  const current = vi.fn(async () => true);
  const s = stage({ host: { remoteBrowser: browser, sessionCurrent: current } });
  const take = vi.fn(async () => true);
  s.host.service.take = take;
  const request = (action: string, key: string, owner: string) =>
    s
      .request(route, {
        body: { action, control: key, ...(action === 'start' ? { url } : {}) },
        session: owner,
      })
      .then((answer) => answer.body);
  return {
    s,
    browser,
    current,
    take,
    start: (key = control, owner = session) => request('start', key, owner),
    stop: (key = control, owner = session) => request('stop', key, owner),
  };
}

it('opens once, isolates the viewer from chat and unrelated sessions, and forgets the browser when stopped', async () => {
  const { s, browser, start, stop, take } = setup();
  expect(await start()).toEqual({ status: 'open', viewer, remainingMs: 150000 });
  expect(browser.acquire).toHaveBeenCalledExactlyOnceWith(new URL(url), 'origin');
  expect(browser.view).toHaveBeenCalledExactlyOnceWith('opaque-id', new URL(url));
  expect(take).toHaveBeenCalledExactlyOnceWith('remoteBrowsers');
  await stop(control, 'session-2');
  await stop(other);
  s.person.sessionEnded('session-2');
  await s.calm();
  expect(browser.close).not.toHaveBeenCalled();
  expect(await start(third)).toEqual({ status: 'busy' });
  expect(await start()).not.toHaveProperty('viewer');
  expect(browser.view).toHaveBeenCalledTimes(1);
  const persisted = s.sql
    .all("SELECT name FROM sqlite_master WHERE type='table'")
    .map(({ name }) => s.sql.all('SELECT * FROM ' + String(name)));
  const records = JSON.stringify([
    persisted,
    await s.request('GET /start'),
    await s.request('GET /export'),
    s.world.logs,
  ]);
  for (const privateData of [url, viewer]) expect(records).not.toContain(privateData);
  expect(await stop()).toEqual({ status: 'closed' });
  expect(browser.close).toHaveBeenCalledExactlyOnceWith('opaque-id');
  s.restart();
  expect(await start()).not.toHaveProperty('viewer');
  expect(browser.acquire).toHaveBeenCalledTimes(1);
});

function gate<T>() {
  let open!: (value: T) => void;
  let signal!: () => void;
  const entered = new Promise<void>((resolve) => {
    signal = resolve;
  });
  const held = new Promise<T>((resolve) => {
    open = resolve;
  });
  return {
    open,
    entered,
    wait: () => {
      signal();
      return held;
    },
  };
}

it('rejects invalid routes, private addresses and extra fields before reserving anything', async () => {
  const { s, take, browser, start } = setup();
  const request = { action: 'start', control, url };
  for (const body of [
    { ...request, control: 'wrong' },
    { ...request, action: 'refresh' },
    { ...request, typed: 'input' },
    { ...request, action: 'stop' },
    { ...request, url: 'https://127.0.0.1/login' },
    { ...request, url: 'https://admin:secret@example.org/' },
    { ...request, url: 'https://www.example.org/path?token=value' },
  ]) {
    expect((await s.request(route, { body })).status).toBe(400);
  }
  expect((await s.request(route, { body: request, query: { site: url } })).status).toBe(400);
  expect((await s.request(route, { body: request, session: '' })).status).toBe(401);
  expect(take).not.toHaveBeenCalled();
  expect(browser.acquire).not.toHaveBeenCalled();
  expect(await start()).toHaveProperty('viewer');
  expect((await stage().request(route, { body: request })).body).toEqual({ status: 'unavailable' });
});

function reviewedStart() {
  const fixture = setup();
  const policy = vi.fn(async (): Promise<{ network: 'application' | 'origin' | 'web' }> => ({
    network: 'application',
  }));
  fixture.s.host.platform.remoteBrowserNetwork = policy;
  const body = { action: 'start', control, url, network: 'web' };
  const open = () => fixture.s.request(route, { body, session }).then((result) => result.body);
  return { ...fixture, policy, body, open };
}

it.each(['application', 'web', 'origin'] as const)(
  'applies the project preference %s to a reviewed tab without sharing the destination',
  async (network) => {
    const { browser, open, policy } = reviewedStart();
    policy.mockResolvedValue({ network });
    expect(await open()).toHaveProperty('viewer');
    expect(policy).toHaveBeenCalledWith();
    expect(browser.acquire).toHaveBeenCalledExactlyOnceWith(
      new URL(url),
      network === 'origin' ? 'origin' : 'web',
    );
  },
);

it('does not let callers choose a host list or silently expand an old review', async () => {
  const { s, take, browser, policy, body, start } = reviewedStart();
  for (const extra of [
    { network: 'origin' },
    { network: null },
    { network: true },
    { network: '*' },
    { resources: ['other.example.org'] },
    { extra: 1 },
  ]) {
    expect((await s.request(route, { body: { ...body, ...extra }, session })).status).toBe(400);
  }
  expect(policy).not.toHaveBeenCalled();
  expect(take).not.toHaveBeenCalled();
  expect(await start()).toHaveProperty('viewer');
  expect(browser.acquire).toHaveBeenCalledExactlyOnceWith(new URL(url), 'origin');
});

it('fails closed on unknown or unavailable project settings before booking service capacity', async () => {
  for (const answer of [{}, { network: 'other' }, undefined]) {
    const { browser, open, policy, take } = reviewedStart();
    if (answer) policy.mockResolvedValue(answer as never);
    else policy.mockRejectedValue(new Error('private'));
    expect(await open()).toEqual({ status: 'unavailable' });
    expect(take).not.toHaveBeenCalled();
    expect(browser.acquire).not.toHaveBeenCalled();
  }
});

it('keeps a cancellation while waiting for the project preference', async () => {
  const { browser, open, stop, policy, take } = reviewedStart();
  const read = gate<{ network: 'web' }>();
  policy.mockImplementationOnce(read.wait);
  const pending = open();
  await read.entered;
  await stop();
  read.open({ network: 'web' });
  expect(await pending).toEqual({ status: 'closed' });
  expect(take).not.toHaveBeenCalled();
  expect(browser.acquire).not.toHaveBeenCalled();
});

it('closes the tab without sending a URL if the project narrows access during launch', async () => {
  const { browser, open, policy } = reviewedStart();
  policy.mockResolvedValueOnce({ network: 'web' }).mockResolvedValue({ network: 'origin' });
  expect(await open()).toEqual({ status: 'unavailable' });
  expect(browser.view).not.toHaveBeenCalled();
  expect(browser.close).toHaveBeenCalledExactlyOnceWith('opaque-id');
});

it('keeps a stop before a delayed start across a restart', async () => {
  const { s, start, stop, browser, take } = setup();
  expect(await stop()).toEqual({ status: 'closed' });
  s.restart();
  expect(await start()).toEqual({ status: 'closed' });
  expect(take).not.toHaveBeenCalled();
  expect(browser.acquire).not.toHaveBeenCalled();
});

it('does not debit the person or reuse a request after a service denial', async () => {
  const { s, take, start, stop, browser } = setup();
  take.mockResolvedValueOnce(false);
  expect(await start()).toEqual({ status: 'limit', scope: 'service' });
  expect(await start()).toEqual({ status: 'closed' });
  expect(browser.acquire).not.toHaveBeenCalled();
  expect(s.core.today('remoteBrowsers')).toBe(0);
  expect(await start(other)).toHaveProperty('viewer');
  await stop(other);
  expect(s.core.today('remoteBrowsers')).toBe(1);
  expect(take).toHaveBeenCalledTimes(2);
});

it('keeps previous starts, stops at twelve across sessions, then resets at UTC midnight', async () => {
  const { s, take, start, stop, browser } = setup();
  for (let i = 0; i < 3; i++) expect(s.core.takeToday('remoteBrowsers', 3)).toBe(true);
  s.restart();
  for (let i = 3; i < 12; i++) {
    const key = control.slice(0, -1) + i.toString(16);
    expect(await start(key)).toHaveProperty('viewer');
    await stop(key);
  }
  s.restart();
  expect(await start(control, 'session-2')).toEqual({ status: 'limit', scope: 'person' });
  expect(browser.acquire).toHaveBeenCalledTimes(9);
  expect(take).toHaveBeenCalledTimes(9);
  expect(s.core.today('remoteBrowsers')).toBe(12);
  expect(s.core.today('temporarySearches')).toBe(0);
  const midnight = new Date(s.world.now).setUTCHours(24, 0, 0, 0);
  await s.until(midnight - 1);
  expect(await start(other, 'session-2')).toEqual({ status: 'limit', scope: 'person' });
  await s.until(midnight);
  expect(await start(third, 'session-2')).toHaveProperty('viewer');
  expect(s.core.today('remoteBrowsers')).toBe(1);
});

it('does not start under a shared reservation that crossed a day boundary', async () => {
  const { s, start, take, browser } = setup();
  s.world.now = new Date(s.world.now).setUTCHours(23, 59, 59, 999);
  take.mockImplementationOnce(async () => {
    s.world.now += 1;
    return true;
  });
  expect(await start()).toEqual({ status: 'unavailable' });
  expect(s.core.today('remoteBrowsers')).toBe(0);
  expect(browser.acquire).not.toHaveBeenCalled();
  expect(await start(other)).toHaveProperty('viewer');
});

it('serializes launches and cancels an opening while waiting for budget', async () => {
  const { s, start, stop, take, browser } = setup();
  const budget = gate<boolean>();
  take.mockImplementationOnce(budget.wait);
  const first = start();
  await budget.entered;
  expect(await start(other)).toEqual({ status: 'busy' });
  expect(await start()).not.toHaveProperty('viewer');
  await stop();
  budget.open(true);
  expect(await first).toEqual({ status: 'closed' });
  expect(s.core.today('remoteBrowsers')).toBe(0);
  expect(browser.acquire).not.toHaveBeenCalled();
  expect(take).toHaveBeenCalledTimes(1);
});

it.each(['stop', 'logout', 'leave', 'expiry'])(
  'closes late acquisition after %s without releasing a viewer',
  async (action) => {
    const { s, start, stop, browser } = setup();
    const acquire = gate<string>();
    browser.acquire.mockImplementationOnce(acquire.wait);
    const pending = start();
    await acquire.entered;
    if (action === 'stop') await stop();
    else if (action === 'logout') s.person.sessionEnded(session);
    else if (action === 'leave') expect(await s.person.leave()).toBe(false);
    else await s.until(s.world.now + 150000);
    await s.calm();
    acquire.open('late-id');
    expect(await pending).not.toHaveProperty('viewer');
    expect(browser.view).not.toHaveBeenCalled();
    expect(browser.close).toHaveBeenCalledExactlyOnceWith('late-id');
    if (action === 'leave') expect(await s.person.leave()).toBe(true);
  },
);

it('rechecks ownership before contact and after receiving a viewer', async () => {
  const { start, current, browser } = setup();
  current.mockResolvedValueOnce(false);
  expect(await start()).not.toHaveProperty('viewer');
  expect(browser.acquire).not.toHaveBeenCalled();
  browser.view.mockImplementationOnce(async () => {
    current.mockResolvedValue(false);
    return viewer;
  });
  expect(await start(other)).not.toHaveProperty('viewer');
  expect(browser.view).toHaveBeenCalledTimes(1);
  expect(browser.close).toHaveBeenCalledExactlyOnceWith('opaque-id');
});

it('does not let a late view clear the reservation of the next opening', async () => {
  const { start, stop, browser } = setup();
  const previous = gate<string>();
  browser.view.mockImplementationOnce(previous.wait);
  const one = start();
  await previous.entered;
  expect(await stop()).toEqual({ status: 'closed' });
  const later = gate<string>();
  browser.acquire.mockImplementationOnce(later.wait);
  const two = start(other);
  await later.entered;
  previous.open(viewer);
  expect(await one).not.toHaveProperty('viewer');
  await stop(other);
  later.open('next-id');
  expect(await two).not.toHaveProperty('viewer');
  expect(browser.close.mock.calls).toEqual([['opaque-id'], ['next-id']]);
});

it('recovers the absolute timeout and a failed close after restarts', async () => {
  const { s, start, browser } = setup();
  const began = s.world.now;
  browser.acquire.mockImplementationOnce(async () => {
    s.world.now += 5_000;
    return 'active';
  });
  expect(await start()).toMatchObject({ remainingMs: 145000 });
  s.restart();
  browser.close.mockRejectedValueOnce(new Error(viewer));
  await s.until(began + 149999);
  expect(browser.close).not.toHaveBeenCalled();
  await s.until(began + 150000);
  expect(browser.close).toHaveBeenCalledExactlyOnceWith('active');
  s.restart();
  expect(await start(other)).toEqual({ status: 'busy' });
  await s.until(began + 160000);
  expect(browser.close.mock.calls).toEqual([['active'], ['active']]);
  expect(JSON.stringify(s.world.logs)).not.toContain(viewer);
  expect(await start(third)).toHaveProperty('viewer');
});

it('will not acknowledge closure, issue another view or delete state while shutdown is uncertain', async () => {
  const { s, start, stop, browser } = setup();
  browser.close
    .mockRejectedValueOnce(new Error('secret'))
    .mockRejectedValueOnce(new Error('secret'));
  await start();
  expect(await stop()).toEqual({ status: 'unavailable' });
  expect(await start(other)).toEqual({ status: 'busy' });
  expect(await s.person.leave()).toBe(false);
  s.restart();
  expect(await s.person.leave()).toBe(true);
  expect(browser.close).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(s.world.logs)).not.toContain('secret');
});

it('does not expose provider failures or retain a viewer after sign-out', async () => {
  const { s, start, browser } = setup();
  browser.view.mockRejectedValueOnce(new Error(viewer));
  expect(await start()).toEqual({ status: 'unavailable' });
  expect(s.core.today('remoteBrowsers')).toBe(1);
  expect(browser.close).toHaveBeenCalledExactlyOnceWith('opaque-id');
  expect(JSON.stringify(s.world.logs)).not.toContain(viewer);
  expect(await start(other)).toHaveProperty('viewer');
  s.restart();
  s.person.sessionEnded(session);
  await s.calm();
  expect(browser.close).toHaveBeenCalledTimes(2);
});

it('adds the lease tables to an existing object without changing its records', async () => {
  const { s, start } = setup();
  await s.request('POST /messages', {
    body: {
      text: 'A saved question',
      id: 'saved-message',
      at: new Date(s.world.now).toISOString(),
    },
  });
  await s.calm();
  const before = (await s.request('GET /export')).body;
  expect(JSON.stringify(before)).toContain('A saved question');
  s.sql.run('DROP TABLE remote_tab');
  s.sql.run('DROP TABLE remote_used');
  s.sql.run("DELETE FROM steps WHERE part='control'");
  s.restart();
  expect(await start()).toHaveProperty('viewer');
  expect((await s.request('GET /export')).body).toEqual(before);
});

it('does not let a late close after restart delete the shutdown reference for another browser', async () => {
  const { s, start, stop, browser } = setup();
  await start();
  const previous = gate<void>();
  browser.close.mockImplementationOnce(previous.wait);
  const delayed = stop();
  await previous.entered;
  s.restart();
  await s.until(s.world.now + 10000);
  browser.acquire.mockResolvedValueOnce('another-id');
  expect(await start(other)).toHaveProperty('viewer');
  previous.open();
  await delayed;
  await stop(other);
  expect(browser.close).toHaveBeenLastCalledWith('another-id');
});

it('does not let an unregistered provider id escape closure after an interrupted start', async () => {
  const { s, start, browser } = setup();
  const pending = gate<string>();
  browser.acquire.mockImplementationOnce(pending.wait);
  const delayed = start();
  await pending.entered;
  s.restart();
  await s.until(s.world.now + 150000);
  pending.open('late-acquisition');
  expect(await delayed).not.toHaveProperty('viewer');
  expect(browser.close).toHaveBeenCalledExactlyOnceWith('late-acquisition');
});

it('checks sign-in again before disclosing the destination after a delayed acquisition', async () => {
  const { start, current, browser } = setup();
  const launch = gate<string>();
  browser.acquire.mockImplementationOnce(launch.wait);
  const opening = start();
  await launch.entered;
  current.mockResolvedValue(false);
  launch.open('revoked');
  expect(await opening).not.toHaveProperty('viewer');
  expect(browser.view).not.toHaveBeenCalled();
  expect(browser.close).toHaveBeenCalledExactlyOnceWith('revoked');
});
