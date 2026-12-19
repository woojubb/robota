import { createContext, use, useSyncExternalStore } from 'react';

import { LOCALES, type TLocale } from '../../shared/contract';
import { readPart } from '../address';

export const AGENT_TABS = ['knowledge', 'profile', 'messages', 'conversations', 'share'] as const;
export type TAgentTab = (typeof AGENT_TABS)[number];

export type TRoute =
  | { page: 'landing' }
  | { page: 'terms' | 'privacy' }
  | { page: 'desk' | 'create' | 'account' }
  | { page: 'agent'; id: string; tab: TAgentTab }
  | { page: 'missing' };

export function readRoute(path: string): TRoute {
  const [first, second, id, tab, ...more] = path.split('/').filter(Boolean);
  if (more.length > 0) return { page: 'missing' };
  if (!first || (LOCALES.includes(first as TLocale) && !second)) return { page: 'landing' };
  if ((first === 'terms' || first === 'privacy') && !second) return { page: first };
  if (first !== 'app') return { page: 'missing' };
  if (!second) return { page: 'desk' };
  if (second === 'account' && !id) return { page: 'account' };
  if (second === 'new' && !id) return { page: 'create' };
  if (second === 'agents' && id) {
    const known = AGENT_TABS.find((name) => name === (tab ?? AGENT_TABS[0]));
    const agent = readPart(id);
    if (known && agent) return { page: 'agent', id: agent, tab: known };
  }
  return { page: 'missing' };
}

export const agentPath = (id: string, tab: TAgentTab = 'knowledge') =>
  `/app/agents/${encodeURIComponent(id)}/${tab}`;

/**
 * Asked before the page is left: it gets what leaving would do and decides whether and when to do it.
 * The browser's own back and forward are asked too, after the address was put back.
 */
type TGuard = (leave: () => void) => void;
let guard: TGuard | undefined;
export function setLeaveGuard(next: TGuard | undefined): void {
  guard = next;
}

const listeners = new Set<() => void>();
const position = () => (history.state as { position?: number } | null)?.position ?? 0;
// Pages are also rendered where there is no browser, and so no history.
let current = typeof history === 'undefined' ? 0 : position();
let restoring = false;

const announce = () => {
  for (const listener of listeners) listener();
};

function onPopState() {
  if (restoring) {
    restoring = false;
    return;
  }
  const steps = position() - current;
  if (guard && steps !== 0) {
    const ask = guard;
    restoring = true;
    history.go(-steps);
    ask(() => {
      guard = undefined;
      history.go(steps);
    });
    return;
  }
  current = position();
  announce();
}

export function navigate(href: string, options: { replace?: boolean; force?: boolean } = {}): void {
  if (guard && !options.force) {
    guard(() => navigate(href, { ...options, force: true }));
    return;
  }
  guard = undefined;
  if (options.replace) history.replaceState({ position: current }, '', href);
  else {
    current += 1;
    history.pushState({ position: current }, '', href);
  }
  announce();
}

/** Gives the page another address without leaving it, so there is nothing to ask about. */
export function readdress(href: string): void {
  history.replaceState({ position: current }, '', href);
  announce();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) addEventListener('popstate', onPopState);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) removeEventListener('popstate', onPopState);
  };
}

/** The address a page is rendered for outside a browser. */
export const GivenAddress = createContext<string | undefined>(undefined);

/** The address after the host, as it is now. */
export function useAddress(): { path: string; search: string } {
  const given = use(GivenAddress);
  const read = () => given ?? location.pathname + location.search;
  const address = useSyncExternalStore(subscribe, read, read);
  const [path = '/', search = ''] = address.split(/(?=\?)/u);
  return { path, search };
}
