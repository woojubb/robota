import { createContext, use, useCallback, useSyncExternalStore } from 'react';

import { readStored, writeStored } from '../../locale';
import { DRAFTS, leave, onLetGo } from '../leaving';

/**
 * What the owner writes and has not saved yet. It is kept in this browser tab until it is saved or
 * discarded, so another tab of the agent, a reload or an ended session takes nothing away. Signing out
 * does, in every tab. By the address of who wrote it, a space, and what it is.
 */
type TDrafts = Readonly<Record<string, unknown>>;

/** For all tabs to see, one for each that has drafts; it does not say whose or what. */
const UNSAVED = 'desk-unsaved ';
const tab = UNSAVED + Math.random().toString(36).slice(2);

const listeners = new Set<() => void>();
/** The text the storage did not take: there is none, or it is full. It then lasts as long as the page. */
let unstored: string | undefined;
let text = '{}';
let drafts: TDrafts = {};
/** Who is signed in, or was last. */
let person = '';

function read(): TDrafts {
  const now = unstored ?? readStored('session', DRAFTS) ?? '{}';
  if (now === text) return drafts;
  text = now;
  try {
    drafts = JSON.parse(now) as TDrafts;
  } catch {
    // Not ours to read.
    drafts = {};
  }
  return drafts;
}
const writers = (): string[] => [
  ...new Set(Object.keys(read()).map((key) => key.slice(0, key.indexOf(' ')))),
];

const changed = () => {
  writeStored('local', tab, writers().length > 0 ? '1' : null);
  for (const listener of listeners) listener();
};

function write(next: TDrafts): void {
  const now = Object.keys(next).length > 0 ? JSON.stringify(next) : null;
  writeStored('session', DRAFTS, now);
  unstored = now === null || readStored('session', DRAFTS) === now ? undefined : now;
  changed();
}

const without = (start: string) => {
  const kept = Object.entries(read()).filter(([key]) => !key.startsWith(start));
  if (kept.length < Object.keys(read()).length) write(Object.fromEntries(kept));
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

changed();
onLetGo(() => {
  unstored = undefined;
  changed();
});
addEventListener('pageshow', changed);
addEventListener('pagehide', () => writeStored('local', tab, null));
// Closing the tab is what does take them away.
addEventListener('beforeunload', (event) => {
  if (person ? writers().includes(person) : writers().length > 0) event.preventDefault();
});

/** Whose drafts are written and shown: another person who signs in here does not get them. */
export const DraftOwner = createContext('');

/** Says who is signed in, so nobody is asked about the text of somebody else. */
export function setPerson(email: string): void {
  person = email;
}

/** Those who were here before and left something unsaved in this tab. */
export const draftWriters = writers;

const tabsWithDrafts = (): string[] => {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(UNSAVED));
  } catch {
    return [];
  }
};

/** Whether signing out takes away unsaved text: this person's here, or any in another tab. */
export const unsavedAnywhere = (email: string): boolean =>
  writers().includes(email) || tabsWithDrafts().some((key) => key !== tab);

/** Signed out, or the account deleted: nothing of the person stays in this browser. */
export function forgetEverywhere(): void {
  leave();
  // Also of a tab that broke down and cannot take its own back.
  for (const key of tabsWithDrafts()) writeStored('local', key, null);
}

/** Forgets the person's drafts whose names start like this. */
export function useDropDrafts(): (start: string) => void {
  const owner = use(DraftOwner);
  return useCallback((start) => without(`${owner} ${start}`), [owner]);
}

/** The names of the person's drafts that start like this. */
export function useDraftNames(start: string): string[] {
  const before = `${use(DraftOwner)} `;
  return Object.keys(useSyncExternalStore(subscribe, read))
    .filter((key) => key.startsWith(before + start))
    .map((key) => key.slice(before.length));
}

/** What is left of a draft after `sent` was saved: nothing, unless it was written on meanwhile. */
export const afterSaving =
  <T>(sent: T | undefined) =>
  (now: T | undefined): T | undefined =>
    JSON.stringify(now) === JSON.stringify(sent) ? undefined : now;

type TChange<T> = T | undefined | ((now: T | undefined) => T | undefined);

/** One draft, which every place that names it shares; `undefined` is none. */
export function useDraft<T>(name: string): [T | undefined, (next: TChange<T>) => void] {
  const key = `${use(DraftOwner)} ${name}`;
  const draft = useSyncExternalStore(subscribe, read)[key] as T | undefined;
  const set = useCallback(
    (next: TChange<T>) => {
      const { [key]: before, ...rest } = read();
      const value =
        typeof next === 'function'
          ? (next as (now: T | undefined) => T | undefined)(before as T | undefined)
          : next;
      write(value === undefined ? rest : { ...rest, [key]: value });
    },
    [key],
  );
  return [draft, set];
}
