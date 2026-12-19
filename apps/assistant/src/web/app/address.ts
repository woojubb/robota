/** Where one is: the screens of the desk and their addresses. */
import { useMemo, useSyncExternalStore, type MouseEvent } from 'react';

export const SCREENS = ['talk', 'agenda', 'memory', 'settings'] as const;
export type TScreen = (typeof SCREENS)[number];

export interface IPlace {
  screen: TScreen;
  /** The item of the conversation to open it at. */
  at?: number;
}

export const addressOf = (screen: TScreen): string =>
  screen === 'talk' ? '/app' : `/app/${screen}`;

export function readAddress(href: string): IPlace {
  const { pathname, searchParams } = new URL(href, 'https://desk.invalid');
  const screen = SCREENS.find((name) => addressOf(name) === pathname.replace(/\/$/u, '')) ?? 'talk';
  const at = Number(searchParams.get('at') ?? Number.NaN);
  return screen === 'talk' && Number.isSafeInteger(at) && at > 0 ? { screen, at } : { screen };
}

/** One visit of an address; the same address again is another visit. */
interface IVisit {
  href: string;
}
const here = (): IVisit => ({ href: location.pathname + location.search });
let visit: IVisit | undefined;
const listeners = new Set<() => void>();

function announce(): void {
  visit = here();
  for (const listener of listeners) listener();
}

/** A press on a notification, told by the service worker: it loads the page anew when nobody answers. */
export function followNotifications(): () => void {
  const worker = 'serviceWorker' in navigator ? navigator.serviceWorker : undefined;
  const onMessage = ({ data, ports }: MessageEvent) => {
    const href = (data as { open?: unknown } | null)?.open;
    if (typeof href !== 'string' || !/^\/app(?:[/?]|$)/u.test(href)) return;
    ports[0]?.postMessage('gone there');
    go(href);
  };
  worker?.addEventListener('message', onMessage);
  return () => worker?.removeEventListener('message', onMessage);
}

/** For the next person at this browser: the conversation, and not where the last one was. */
export const startOver = (): void => history.replaceState(null, '', addressOf('talk'));

export function go(href: string): void {
  history.pushState(null, '', href);
  announce();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    visit = here();
    addEventListener('popstate', announce);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    removeEventListener('popstate', announce);
    visit = undefined;
  };
}

/** The same object as long as nobody went anywhere. */
export function usePlace(): IPlace {
  const now = useSyncExternalStore(subscribe, () => (visit ??= here()));
  return useMemo(() => readAddress(now.href), [now]);
}

/** Links between the screens change the address without loading the page again. */
export function followLink(event: MouseEvent): void {
  const link = event.target instanceof Element ? event.target.closest('a') : null;
  if (!link || event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (link.target || link.hasAttribute('download') || link.origin !== location.origin) return;
  if (link.pathname !== '/app' && !link.pathname.startsWith('/app/')) return;
  if (link.hash) return;
  event.preventDefault();
  go(link.pathname + link.search);
}
