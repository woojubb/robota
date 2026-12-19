import { readStored, writeStored } from '../locale';

/**
 * What a tab holds of a person ends when they sign out, in every tab of the browser, also in one that
 * hears of it only when it is opened again. For that the browser keeps a random mark from the first
 * sign-in to the next signing out, and each tab the one it was used under: once they differ, the person
 * has left. The mark says nothing about who it was.
 */
const MARK = 'desk-mark';
/** What a tab holds of a person, all of it for this tab alone. */
export const DRAFTS = 'desk-drafts';
export const CODE_REQUESTS = 'desk-sign-in';

const listeners = new Set<(elsewhere: boolean) => void>();

function letGo(elsewhere: boolean): void {
  for (const key of [DRAFTS, CODE_REQUESTS, MARK]) writeStored('session', key, null);
  for (const listener of listeners) listener(elsewhere);
}

const isOver = (): boolean => {
  const own = readStored('session', MARK);
  return own !== null && own !== readStored('local', MARK);
};
const look = () => {
  if (isOver()) letGo(true);
};

/** Somebody is signed in here from now on. */
export function arrive(): void {
  if (isOver()) letGo(false);
  const mark = readStored('local', MARK) ?? Math.random().toString(36).slice(2);
  writeStored('local', MARK, mark);
  // Without a storage the tabs share, none of them can hear of the others.
  if (readStored('local', MARK) === mark) writeStored('session', MARK, mark);
}

/** They signed out, here and so everywhere. */
export function leave(): void {
  writeStored('local', MARK, null);
  letGo(false);
}

/** Hears that this tab has let go, and whether the person left in another one. */
export function onLetGo(listener: (elsewhere: boolean) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

look();
addEventListener('pageshow', look);
addEventListener('storage', ({ key, newValue }) => {
  if (key === MARK && newValue === null) letGo(true);
  else look();
});
