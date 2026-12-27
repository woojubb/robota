import { afterEach, expect, it, vi } from 'vitest';

import { browserPush, madeWithPushKey } from '../push.js';

const origin = 'https://alerts.example';
const push = browserPush({
  scope: '/alerts/',
  script: '/worker.js',
  readyMs: 100,
  page: () => ({ location: { origin }, navigator }),
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function browser() {
  const worker = Object.assign(new EventTarget(), {
    scriptURL: new URL('/worker.js', origin).href,
    state: 'installing',
  });
  const subscribe = vi.fn(async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => ({
    options: { applicationServerKey: applicationServerKey.buffer },
  }));
  const registration = Object.assign(new EventTarget(), {
    scope: new URL('/alerts/', origin).href,
    active: null as typeof worker | null,
    installing: worker,
    pushManager: { getSubscription: async () => null, subscribe },
  });
  const stopWatching = vi.spyOn(registration, 'removeEventListener');
  const stopTracking = vi.spyOn(worker, 'removeEventListener');
  const serviceWorker = { register: async () => registration, getRegistration: async () => undefined };
  vi.stubGlobal('navigator', { serviceWorker });
  return { worker, registration, subscribe, stopWatching, stopTracking };
}

it.each([
  ['AAECAw', [0, 1, 2, 3]],
  ['-_8=', [251, 255]],
  [Buffer.alloc(65, 7).toString('base64url'), Array.from(Buffer.alloc(65, 7))],
] as const)('subscribes with the bytes of the URL-safe public key %s', async (key, bytes) => {
  const { registration, worker } = browser();
  worker.state = 'activated';
  registration.active = worker;
  const subscription = await push.subscribe(() => key, () => true);
  expect([...new Uint8Array(subscription.options.applicationServerKey!)]).toEqual(bytes);
  expect(madeWithPushKey(subscription, key)).toBe(true);
});

it('gives up on a stalled worker and releases its listeners without requesting a key', async () => {
  vi.useFakeTimers();
  const { stopWatching, stopTracking, subscribe } = browser();
  const key = vi.fn(() => 'AQID');
  const result = expect(push.subscribe(key, () => true)).rejects.toMatchObject({
    reason: 'timeout',
  });
  await vi.advanceTimersByTimeAsync(100);
  await result;
  expect(stopWatching).toHaveBeenCalledWith('updatefound', expect.any(Function));
  expect(stopTracking).toHaveBeenCalledWith('statechange', expect.any(Function));
  expect(key).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('tracks an update during installation and drops every listener once it activates', async () => {
  vi.useFakeTimers();
  const { worker, registration, stopWatching, stopTracking } = browser();
  const result = push.subscribe(() => '-_8', () => true);
  await vi.advanceTimersByTimeAsync(0);
  const next = Object.assign(new EventTarget(), { scriptURL: worker.scriptURL, state: 'installing' });
  const stopNext = vi.spyOn(next, 'removeEventListener');
  registration.installing = next;
  registration.dispatchEvent(new Event('updatefound'));
  registration.active = next;
  next.state = 'activated';
  next.dispatchEvent(new Event('statechange'));
  const subscription = await result;
  expect(madeWithPushKey(subscription, '-_8=')).toBe(true);
  expect(madeWithPushKey(subscription, 'AAECAw')).toBe(false);
  expect(stopWatching).toHaveBeenCalledWith('updatefound', expect.any(Function));
  expect(stopTracking).toHaveBeenCalledWith('statechange', expect.any(Function));
  expect(stopNext).toHaveBeenCalledWith('statechange', expect.any(Function));
  expect(vi.getTimerCount()).toBe(0);
});

it('refuses a different active script even if it replaced the worker during activation', async () => {
  vi.useFakeTimers();
  const { registration, worker, subscribe } = browser();
  const result = push.subscribe(() => 'AQID', () => true);
  await vi.advanceTimersByTimeAsync(0);
  worker.scriptURL = new URL('/different.js', origin).href;
  worker.state = 'activated';
  registration.active = worker;
  worker.dispatchEvent(new Event('statechange'));
  await expect(result).rejects.toMatchObject({ reason: 'conflict' });
  expect(subscribe).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('refuses identical paths on another origin even if the registration reports both there', async () => {
  const { registration, worker, subscribe } = browser();
  registration.scope = 'https://other.example/alerts/';
  worker.scriptURL = 'https://other.example/worker.js';
  worker.state = 'activated';
  registration.active = worker;
  await expect(push.subscribe(() => 'AQID', () => true)).rejects.toMatchObject({
    reason: 'conflict',
  });
  expect(subscribe).not.toHaveBeenCalled();
});
