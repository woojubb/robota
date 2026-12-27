// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CallError } from '../../app/client';
import type { IDesk, IDeskActions } from '../../app/desk';
import { renderOnDesk } from '../../dev/render';
import { sampleDesk } from '../../dev/sample-desk';
import { settle, subscribe, unsubscribe } from '../browser';
import { readOwner, writeOwner } from '../owner';
import { PushCard, PushRow } from '..';
import { standInCaches } from './caches';

const KEY = 'AQID';
const ASKING = /^When the browser asks/u;
const bytes = (...values: number[]) => Uint8Array.from(values).buffer;

/** A browser that can be notified: what it was asked, and the one subscription it holds. */
async function browser(
  options: {
    permission?: NotificationPermission;
    answers?: NotificationPermission;
    subscribed?: ArrayBuffer;
    owner?: string;
  } = {},
) {
  const log: string[] = [];
  const held = (key: ArrayBuffer, endpoint: string) => ({
    endpoint,
    options: { applicationServerKey: key },
    toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
    unsubscribe: async () => {
      log.push('unsubscribe');
      subscription = null;
      return true;
    },
  });
  let subscription = options.subscribed
    ? held(options.subscribed, 'https://push.example/old')
    : null;
  const onScreen = [{ close: () => log.push('close') }];
  const registration = {
    scope: new URL('/app', location.origin).href,
    active: { scriptURL: new URL('/worker.js', location.origin).href, state: 'activated' },
    getNotifications: async () => onScreen,
    pushManager: {
      getSubscription: async () => subscription,
      subscribe: async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
        log.push('subscribe');
        subscription = held(applicationServerKey.slice().buffer, 'https://push.example/new');
        return subscription;
      },
    },
  };
  let registered = subscription !== null;
  const notification = {
    permission: options.permission ?? (options.subscribed ? 'granted' : 'default'),
    requestPermission: async () => {
      log.push('ask');
      notification.permission = options.answers ?? 'granted';
      return notification.permission;
    },
  };
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('caches', standInCaches());
  vi.stubGlobal('Notification', notification);
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      register: async (url: string, { scope }: { scope: string }) => {
        log.push(`register ${url} for ${scope}`);
        registered = true;
        return registration;
      },
      getRegistration: async () => (registered ? registration : undefined),
      ready: Promise.resolve(registration),
    },
  });
  if (options.owner) await writeOwner(options.owner);
  return { log, notification, registration, held: () => subscription };
}
const answers = {
  'PUT /devices': () => ({ devices: 1 }),
  'DELETE /devices': () => ({ devices: 0 }),
};
const row = (change: Partial<IDesk & IDeskActions> = {}, given: object = answers) =>
  renderOnDesk(<PushRow />, { pushKey: KEY, ...change }, given);
const said = (text: RegExp) => screen.findByText(text);
const flip = () => fireEvent.click(screen.getByRole('switch'));
const isOn = () => screen.getByRole('switch').getAttribute('aria-checked') === 'true';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('notifications of this browser', () => {
  it('are asked for on a press only, then subscribed and told to the service', async () => {
    const { log } = await browser();
    const { calls } = row();
    expect(await said(/^While they are off, I tell you by mail/u)).toBeTruthy();
    expect(log).toEqual([]);
    flip();
    expect(await said(/^On\. I tell you even when this page is closed/u)).toBeTruthy();
    expect(isOn()).toBe(true);
    expect(log).toEqual(['ask', 'register /worker.js for /app', 'subscribe']);
    expect(calls).toMatchObject([
      {
        route: 'PUT /devices',
        body: { endpoint: 'https://push.example/new', keys: { p256dh: 'p', auth: 'a' } },
      },
    ]);
  });

  it('say how to allow them when the browser refused, and leave nothing registered', async () => {
    const { log } = await browser({ answers: 'denied' });
    row();
    await said(/^While they are off/u);
    flip();
    expect(await said(/^The browser blocks notifications\. Press the icon/u)).toBeTruthy();
    expect(log).toEqual(['ask']);
    expect(isOn()).toBe(false);
  });

  it('notice when they were allowed in the settings of the browser', async () => {
    const { notification } = await browser({ permission: 'denied' });
    row();
    await said(/^The browser blocks notifications/u);
    notification.permission = 'default';
    fireEvent.focus(window);
    expect(await said(/^While they are off/u)).toBeTruthy();
  });

  it('go on asking whatever a check of an earlier moment or of this one finds', async () => {
    const { notification } = await browser();
    row();
    await said(/^While they are off/u);
    let answerCheck: (nothing: undefined) => void = () => undefined;
    vi.spyOn(navigator.serviceWorker, 'getRegistration').mockReturnValueOnce(
      new Promise<undefined>((resolve) => {
        answerCheck = resolve;
      }),
    );
    fireEvent.focus(window);
    let answerQuestion: (permission: NotificationPermission) => void = () => undefined;
    notification.requestPermission = () =>
      new Promise((resolve) => {
        answerQuestion = resolve;
      });
    flip();
    expect(await said(ASKING)).toBeTruthy();

    // The check that was under way when the switch was pressed.
    await act(async () => answerCheck(undefined));
    expect(screen.queryByText(ASKING)).toBeTruthy();
    // The window has the focus again while the question of the browser is still open.
    await act(async () => fireEvent.focus(window));
    expect(screen.queryByText(ASKING)).toBeTruthy();

    notification.permission = 'granted';
    await act(async () => answerQuestion('granted'));
    expect(await said(/^On\./u)).toBeTruthy();
  });

  it('say so where they are not possible', async () => {
    row();
    expect(await said(/cannot be turned on in this browser/u)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('switch').disabled).toBe(true);
  });

  it('say what is left when mail is off too', async () => {
    await browser();
    const { profile } = sampleDesk('en').desk;
    row({ profile: { ...profile, mailReminders: false } });
    expect(await said(/^Notifications and mail are both off/u)).toBeTruthy();
  });

  it('are subscribed again for another key of the service', async () => {
    const { log } = await browser({ subscribed: bytes(9, 9), owner: 'p1' });
    row();
    await said(/^While they are off/u);
    flip();
    await said(/^On\./u);
    expect(log.slice(-2)).toEqual(['unsubscribe', 'subscribe']);
  });

  it('reuses an existing subscription for the same person and application key', async () => {
    const { log, held } = await browser({ subscribed: bytes(1, 2, 3), owner: 'p1' });
    const original = held();
    const { desk, calls } = sampleDesk('en', { pushKey: KEY }, answers);
    await subscribe(desk);
    expect(held()).toBe(original);
    expect(log).toEqual(['register /worker.js for /app']);
    expect(calls).toMatchObject([
      { route: 'PUT /devices', body: { endpoint: 'https://push.example/old' } },
    ]);
  });

  it('uses the worker that was registered even when another one controls this page', async () => {
    const other = await browser({ subscribed: bytes(1, 2, 3) });
    other.registration.scope = new URL('/', location.origin).href;
    const { log } = await browser();
    Object.defineProperty(navigator.serviceWorker, 'ready', {
      value: Promise.resolve(other.registration),
    });
    const { desk, calls } = sampleDesk('en', { pushKey: KEY }, answers);
    await subscribe(desk);
    expect(other.log).toEqual([]);
    expect(log).toEqual(['register /worker.js for /app', 'subscribe']);
    expect(calls.map(({ route }) => route)).toEqual(['PUT /devices']);
  });

  it('leaves another script at the app scope alone on startup, press and sign-out', async () => {
    const { log, held, registration } = await browser({ subscribed: bytes(1, 2, 3), owner: 'p1' });
    registration.active.scriptURL = new URL('/different.js', location.origin).href;
    const { desk, calls } = sampleDesk('en', { pushKey: KEY }, answers);
    await settle(desk);
    await expect(subscribe(desk)).rejects.toThrow();
    await unsubscribe('p1', desk.call);
    expect(log).toEqual([]);
    expect(calls).toEqual([]);
    expect(held()).not.toBeNull();
  });

  it('never reports or ends a broader registration that happens to cover the app', async () => {
    const { log, registration, held } = await browser({ subscribed: bytes(1, 2, 3), owner: 'p1' });
    registration.scope = new URL('/', location.origin).href;
    const { desk, calls } = sampleDesk('en', { pushKey: KEY }, answers);
    await settle(desk);
    await unsubscribe('p1', desk.call);
    expect(log).toEqual([]);
    expect(calls).toEqual([]);
    expect(held()).not.toBeNull();
  });

  it('of another person are named as such, and taken over on a press', async () => {
    const { log } = await browser({ subscribed: bytes(1, 2, 3), owner: 'somebody' });
    row();
    expect(await said(/^This browser has notifications of another person/u)).toBeTruthy();
    expect(isOn()).toBe(false);
    flip();
    await said(/^On\./u);
    expect(log.slice(-2)).toEqual(['unsubscribe', 'subscribe']);
    expect(await readOwner()).toBe('p1');
  });

  it('are off again when the service did not take them', async () => {
    const { held } = await browser();
    const refused = () => {
      throw new CallError('offline');
    };
    row({}, { 'PUT /devices': refused });
    await said(/^While they are off/u);
    flip();
    expect((await screen.findByRole('alert')).textContent).toMatch(/connection broke/u);
    expect(isOn()).toBe(false);
    expect(held()).toBeNull();
  });

  it('end in the browser and at the service when turned off', async () => {
    const { held } = await browser({ subscribed: bytes(1, 2, 3), owner: 'p1' });
    const { calls } = row();
    await said(/^On\./u);
    flip();
    await said(/^While they are off/u);
    expect(held()).toBeNull();
    expect(calls).toEqual([
      { route: 'DELETE /devices', body: { endpoint: 'https://push.example/old' } },
    ]);
  });
});

describe('the card that offers them', () => {
  it('turns them on', async () => {
    await browser();
    renderOnDesk(<PushCard />, { pushKey: KEY }, answers);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));
    expect(await said(/^On\./u)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('is put off for good on this browser, and says where they are found later', async () => {
    await browser();
    const { unmount } = renderOnDesk(<PushCard />, { pushKey: KEY });
    fireEvent.click(await screen.findByRole('button', { name: 'Later' }));
    expect(await said(/in the settings at any time/u)).toBeTruthy();
    unmount();
    renderOnDesk(<PushCard />, { pushKey: KEY });
    expect(await said(/in the settings at any time/u)).toBeTruthy();
  });
});

describe('at the start of the page', () => {
  it("tells the service of one's own again, and ends another person's", async () => {
    const own = await browser({ subscribed: bytes(1, 2, 3), owner: 'p1' });
    const { desk, calls } = sampleDesk('en', { pushKey: KEY }, answers);
    await settle(desk);
    expect(calls.map(({ route }) => route)).toEqual(['PUT /devices']);
    expect(own.held()).not.toBeNull();
    const foreign = await browser({ subscribed: bytes(1, 2, 3), owner: 'somebody' });
    await settle(desk);
    expect(foreign.held()).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('leaves nothing on the screen for the next person once they ended', async () => {
    const { log } = await browser({ subscribed: bytes(1, 2, 3), owner: 'p1' });
    await unsubscribe('p1');
    expect(log).toEqual(['unsubscribe', 'close']);
    expect(await readOwner()).toBeUndefined();
  });

  it('leaves those of the next person alone when a page left open ends its own', async () => {
    const { log, held } = await browser({ subscribed: bytes(1, 2, 3), owner: 'somebody' });
    await unsubscribe('p1');
    expect(log).toEqual([]);
    expect(held()).not.toBeNull();
    expect(await readOwner()).toBe('somebody');
  });
});
