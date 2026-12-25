import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PERSON_HEADER } from '../../../shared/contract';
import { OWNER_ENTRY } from '../owner';
import { installWorker, readPush, type IWorkerScope } from '../worker-core';

const ORIGIN = 'https://desk.example';
type TListener = (event: unknown) => void;

function start(
  options: { pages?: ReturnType<typeof page>[]; language?: string; owner?: string } = {},
) {
  const listeners = new Map<string, TListener>();
  const happened: string[] = [];
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const scope = {
    location: { origin: ORIGIN },
    navigator: { language: options.language ?? 'en-US' },
    registration: {
      showNotification: async (title: string, how: Record<string, unknown>) => {
        shown.push({ title, options: how });
        happened.push('shown');
      },
    },
    clients: {
      matchAll: async () => options.pages ?? [],
      openWindow: vi.fn(async (_url: string) => undefined),
      claim: async () => undefined,
    },
    fetch: vi.fn(async (_url: string, _init: RequestInit) => {
      happened.push('reported');
      return { status: 200 };
    }),
    caches: {
      match: async (path: string) =>
        options.owner && path === OWNER_ENTRY ? new Response(options.owner) : undefined,
    },
    skipWaiting: async () => undefined,
    addEventListener: (type: string, listener: TListener) => void listeners.set(type, listener),
  };
  installWorker(scope as unknown as IWorkerScope);
  /** Resolves when the worker may be put to sleep. */
  async function happen(type: string, event: object): Promise<void> {
    const work: Promise<unknown>[] = [];
    listeners.get(type)?.({ ...event, waitUntil: (one: Promise<unknown>) => void work.push(one) });
    await Promise.all(work);
  }
  return {
    scope,
    listeners,
    shown,
    happened,
    push: (text: string | null) =>
      happen('push', { data: text === null ? null : { text: () => text } }),
    press: async (data: unknown) => {
      const close = vi.fn();
      await happen('notificationclick', { notification: { close, data } });
      return close;
    },
  };
}
function page(url: string, navigate: () => Promise<unknown> = async () => undefined) {
  let told = (): void => undefined;
  return {
    url,
    /** Resolves when the worker has asked it to go somewhere. */
    asked: new Promise<void>((resolve) => (told = resolve)),
    focus: vi.fn(async () => undefined),
    navigate: vi.fn(navigate),
    postMessage: vi.fn((_message: unknown, _ports: readonly MessagePort[]) => told()),
  };
}
/** A page whose program listens: it goes there by itself and says that it did. */
function listening(url: string) {
  const open = page(url);
  open.postMessage.mockImplementation((_message, [port]) => port?.postMessage('gone there'));
  return open;
}
const message = (change: object = {}) =>
  JSON.stringify({ title: 'Desk · 9:00 AM', body: 'Time for the tax papers.', pos: 12, ...change });

afterEach(() => void vi.useRealTimers());

describe('a notification', () => {
  it('shows the words it was sent, and says that it did once it has', async () => {
    const worker = start();
    await worker.push(message());
    expect(worker.shown).toEqual([
      {
        title: 'Desk · 9:00 AM',
        options: { body: 'Time for the tax papers.', tag: '12', lang: 'en-US', data: { pos: 12 } },
      },
    ]);
    expect(worker.happened).toEqual(['shown', 'reported']);
    const [url, init] = worker.scope.fetch.mock.calls[0] ?? [];
    expect([url, init?.method, init?.credentials, init?.body]).toEqual([
      '/api/me/shown',
      'POST',
      'same-origin',
      '{"pos":12}',
    ]);
  });

  it.each([
    ['no answer', () => Promise.reject(new Error('offline'))],
    ['a failure of the service', async () => ({ status: 503 })],
  ])('reports a second time after %s, and keeps the worker awake for it', async (_what, first) => {
    vi.useFakeTimers();
    const worker = start();
    worker.scope.fetch.mockImplementationOnce(first);
    const asleep = vi.fn();
    const work = worker.push(message()).then(asleep);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(worker.scope.fetch).toHaveBeenCalledTimes(1);
    expect(asleep).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    await work;
    expect(worker.scope.fetch).toHaveBeenCalledTimes(2);
  });

  it('is reported for the person who turned notifications on here, not for who is signed in', async () => {
    const worker = start({ owner: 'p1' });
    await worker.push(message());
    const [, init] = worker.scope.fetch.mock.calls[0] ?? [];
    expect(new Headers(init?.headers).get(PERSON_HEADER)).toBe('p1');
  });

  it('is there also for a message it cannot read, in the language of the browser', async () => {
    const worker = start();
    for (const raw of [null, '', 'not json', '[1]', 'null', '{"pos":"x"}']) await worker.push(raw);
    expect(worker.shown).toHaveLength(6);
    for (const { title, options } of worker.shown) {
      expect([title, options['body']]).toEqual(['Desk', 'There is something new for you.']);
      expect(options['data']).toEqual({});
    }
    expect(worker.scope.fetch).not.toHaveBeenCalled();
    expect(readPush(undefined, 'ko-KR').body).not.toBe(readPush(undefined, 'fr').body);
  });

  it('shows plain text within bounds and keeps its lines', () => {
    const raw = message({ title: 'x'.repeat(300), body: 'One\u202e thing.\n\n  And  2 more.' });
    const { title, body } = readPush(raw, 'en');
    expect([...title]).toHaveLength(100);
    expect(body).toBe('One thing.\nAnd 2 more.');
  });
});

describe('a press on a notification', () => {
  // The answer of a page never races the clock: time passes only where a test says so.
  beforeEach(() => void vi.useFakeTimers());

  /** Presses while nobody on the page listens, and lets the time to answer pass. */
  async function pressUnheard(worker: ReturnType<typeof start>, open: ReturnType<typeof page>) {
    const pressed = worker.press({ pos: 12 });
    await open.asked;
    expect(open.navigate).not.toHaveBeenCalled();
    await vi.advanceTimersToNextTimerAsync();
    return pressed;
  }

  it('lets the open page go to the message by itself, with everything it holds', async () => {
    const open = listening(`${ORIGIN}/app/settings`);
    const worker = start({ pages: [open] });
    await worker.press({ pos: 12 });
    expect(open.focus).toHaveBeenCalled();
    expect(open.postMessage.mock.calls[0]?.[0]).toEqual({ open: '/app?at=12' });
    expect(open.navigate).not.toHaveBeenCalled();
    expect(worker.scope.clients.openWindow).not.toHaveBeenCalled();
  });

  it('loads the open page anew at the message when nobody there listens', async () => {
    const [other, open] = [page('https://elsewhere.example/app'), page(`${ORIGIN}/app/settings`)];
    const worker = start({ pages: [other, open] });
    const close = await pressUnheard(worker, open);
    expect(close).toHaveBeenCalled();
    expect(open.focus).toHaveBeenCalled();
    expect(open.navigate).toHaveBeenCalledWith('/app?at=12');
    expect(other.focus).not.toHaveBeenCalled();
    expect(worker.scope.clients.openWindow).not.toHaveBeenCalled();
  });

  it('opens a page when there is none, or when the open one cannot be moved', async () => {
    for (const pages of [[], [page(`${ORIGIN}/application`)]]) {
      const worker = start({ pages });
      await worker.press({ pos: 12 });
      expect(worker.scope.clients.openWindow.mock.calls).toEqual([['/app?at=12']]);
    }
    const stuck = page(`${ORIGIN}/app`, () => Promise.reject(new TypeError('not controlled')));
    const beside = start({ pages: [stuck] });
    await pressUnheard(beside, stuck);
    expect(beside.scope.clients.openWindow.mock.calls).toEqual([['/app?at=12']]);
    const worker = start();
    await worker.press(null);
    expect(worker.scope.clients.openWindow).toHaveBeenCalledWith('/app');
  });
});

it('listens for no request of the page', () => {
  expect([...start().listeners.keys()].sort()).toEqual([
    'activate',
    'install',
    'notificationclick',
    'push',
  ]);
});
