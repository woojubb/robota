/**
 * The service worker of the notifications: it shows what was pushed, says that it was shown, and brings
 * the page forward on a press. It answers no requests of the page and keeps nothing. Its scope is given to
 * it, so that a test can stand in for the browser.
 */
import { PERSON_HEADER } from '../../shared/contract';
import { words } from '../messages/push';
import { readOwner } from './owner';

export interface IPushEvent {
  readonly data: { text(): string } | null;
  waitUntil(work: Promise<unknown>): void;
}
export interface IPressEvent {
  readonly notification: { close(): void; readonly data: unknown };
  waitUntil(work: Promise<unknown>): void;
}
export interface IPage {
  readonly url: string;
  focus(): Promise<unknown>;
  navigate(url: string): Promise<unknown>;
  postMessage(message: unknown, ports: readonly MessagePort[]): void;
}
/** What is used of the worker's global scope; the page's own types describe a window. */
export interface IWorkerScope {
  readonly location: { readonly origin: string };
  readonly navigator: { readonly language: string };
  readonly registration: {
    showNotification(
      title: string,
      options: { body: string; tag: string; lang: string; data: { pos?: number } },
    ): Promise<void>;
  };
  readonly clients: {
    matchAll(options: { type: 'window'; includeUncontrolled: boolean }): Promise<readonly IPage[]>;
    openWindow(url: string): Promise<unknown>;
    claim(): Promise<void>;
  };
  readonly caches: Pick<CacheStorage, 'match'>;
  fetch(url: string, init: RequestInit): Promise<{ readonly status: number }>;
  skipWaiting(): Promise<void>;
  addEventListener(type: 'push', listener: (event: IPushEvent) => void): void;
  addEventListener(type: 'notificationclick', listener: (event: IPressEvent) => void): void;
  addEventListener(
    type: 'install' | 'activate',
    listener: (event: { waitUntil(work: Promise<unknown>): void }) => void,
  ): void;
}

const TITLE_CHARS = 100;
const BODY_CHARS = 500;
const AGAIN_MS = 2_000;
/** How long a page has to say that it went to the message by itself. */
const HEARD_MS = 800;
const SERVER_FAILED = 500;

export interface IShown {
  title: string;
  body: string;
  tag: string;
  pos?: number;
}

/** Plain text within a bound, its lines kept, without control or invisible characters. */
function plain(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  const text = value
    .replace(/\p{Cf}/gu, '')
    .split(/\r?\n/u)
    .map((line) => line.replace(/[\p{Cc}\s]+/gu, ' ').trim())
    .filter(Boolean)
    .join('\n');
  const points = [...text];
  return points.length <= limit ? text : `${points.slice(0, limit - 1).join('')}…`;
}

const isPos = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** What a push says. One that cannot be read still becomes a notification, which browsers demand. */
export function readPush(raw: string | undefined, language: string): IShown {
  const usual = words[language.toLowerCase().startsWith('ko') ? 'ko' : 'en'].worker;
  let fields: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(raw ?? '');
    if (typeof parsed === 'object' && parsed !== null) fields = parsed as Record<string, unknown>;
  } catch {
    // allow-fallback: what is no message is shown as news without its words.
  }
  const pos = fields['pos'];
  return {
    title: plain(fields['title'], TITLE_CHARS) || usual.title,
    body: plain(fields['body'], BODY_CHARS) || usual.body,
    // A repeat takes the place of what is shown already.
    tag: isPos(pos) ? String(pos) : 'news',
    ...(isPos(pos) ? { pos } : {}),
  };
}

function textOf(event: IPushEvent): string | undefined {
  try {
    return event.data?.text();
  } catch {
    // allow-fallback: a push whose content cannot be decoded is one without content.
    return undefined;
  }
}

async function show(scope: IWorkerScope, message: IShown): Promise<void> {
  const { title, body, tag, pos } = message;
  await scope.registration.showNotification(title, {
    body,
    tag,
    lang: scope.navigator.language,
    data: { ...(pos === undefined ? {} : { pos }) },
  });
  // Only now is it true. Without the report the message follows by mail, so it is tried twice.
  if (pos === undefined || (await report(scope, pos))) return;
  await new Promise((resolve) => setTimeout(resolve, AGAIN_MS));
  await report(scope, pos);
}

/** Whether the service has answered; a refusal would be the same the second time. */
async function report(scope: IWorkerScope, pos: number): Promise<boolean> {
  try {
    const owner = await readOwner(scope.caches);
    const { status } = await scope.fetch('/api/me/shown', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        ...(owner ? { [PERSON_HEADER]: owner } : {}),
      },
      body: JSON.stringify({ pos }),
    });
    return status < SERVER_FAILED;
  } catch {
    // allow-fallback: no connection just now; the caller tries again.
    return false;
  }
}

/** Asks an open page to go there by itself, which keeps all it holds; whether it said that it did. */
function goneThere(page: IPage, url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const end = (heard: boolean) => {
      clearTimeout(timer);
      port1.close();
      resolve(heard);
    };
    const timer = setTimeout(() => end(false), HEARD_MS);
    port1.onmessage = () => end(true);
    page.postMessage({ open: url }, [port2]);
  });
}

/** Brings an open page to the message, or opens one. */
async function openAt(scope: IWorkerScope, data: unknown): Promise<void> {
  const pos = (data as { pos?: unknown } | null)?.pos;
  const url = isPos(pos) ? `/app?at=${pos}` : '/app';
  const pages = await scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const open = pages.find((page) => {
    const address = new URL(page.url);
    return address.origin === scope.location.origin && /^\/app(?:\/|$)/u.test(address.pathname);
  });
  if (open) {
    try {
      // Focus first: a browser allows it only right after the press.
      await open.focus();
      if (!(await goneThere(open, url))) await open.navigate(url);
      return;
    } catch {
      // allow-fallback: a page that cannot be moved is left alone and another one opened.
    }
  }
  await scope.clients.openWindow(url);
}

export function installWorker(scope: IWorkerScope): void {
  // A new worker takes over at once, and can move the pages that were open before it.
  scope.addEventListener('install', (event) => event.waitUntil(scope.skipWaiting()));
  scope.addEventListener('activate', (event) => event.waitUntil(scope.clients.claim()));
  scope.addEventListener('push', (event) => {
    event.waitUntil(show(scope, readPush(textOf(event), scope.navigator.language)));
  });
  scope.addEventListener('notificationclick', (event) => {
    event.notification.close();
    event.waitUntil(openAt(scope, event.notification.data));
  });
}
