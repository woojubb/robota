/**
 * What the screens share: everything of the person the page knows, kept up to date by the server's
 * changes, and the few things a screen can ask of it. The provider in `app/` fills it.
 */
import { createContext, useContext } from 'react';

import type {
  IBrowserPreview,
  IEntryInput,
  IEntryView,
  IItem,
  IMemoryView,
  IProfile,
  ITurnView,
} from '../../shared/contract';
import type { TCall } from './client';
import type { IKeeper } from './kept';
import type { IUnsent } from './outbox';

export interface IDesk {
  person: string;
  /** The latest change seen on this device, including removals outside the loaded page. */
  rev: number;
  profile: IProfile;
  /** The conversation, the oldest first. */
  items: readonly IItem[];
  more: boolean;
  /** Every item from this position on is loaded. */
  from: number;
  /** How reading what was said before goes. */
  older: 'idle' | 'loading' | 'failed';
  /** Words of the person that are not in the conversation yet. */
  unsent: readonly IUnsent[];
  /** Words of the assistant that came while the conversation was not looked at. */
  unread: number;
  /** Messages the person can still send today, without those on their way. */
  messagesLeft: number;
  browser?: IBrowserPreview[];
  turn?: ITurnView;
  next?: { title: string; at: string };
  entries: readonly IEntryView[];
  memories: readonly IMemoryView[];
  pushKey: string;
  temporarySearch?: boolean;
  /** No connection, or the server does not answer: what is shown may be old. */
  offline: boolean;
}

export interface IDeskActions {
  call: TCall;
  /** Reads the changes now instead of with the next wait, after something this page did. */
  refresh(): void;
  /** Opens a dialog to add an entry, or to change one, with what is given filled in. */
  editEntry(entry: IEntryView | Partial<IEntryInput>): void;
  signOut(): Promise<void>;
  /** Deletes the account and everything in it; `confirm` is the address the person typed. */
  leave(confirm: string): Promise<void>;
  /** The session is gone; the page goes back to signing in. */
  signedOut(): void;
  say(text: string): void;
  sendNow(id: string): void;
  discard(id: string): void;
  /** Reads the items before the first one, with `until` as many as it takes to reach that position. */
  loadOlder(until?: number): void;
  /** The item was in view on a visible page. */
  shown(item: IItem): void;
  /** The conversation is being looked at. */
  seen(): void;
  /** What stays on this browser. */
  kept: IKeeper;
}

export const DeskContext = createContext<(IDesk & IDeskActions) | undefined>(undefined);
export function useDesk(): IDesk & IDeskActions {
  const desk = useContext(DeskContext);
  if (!desk) throw new Error('useDesk is for screens inside the desk');
  return desk;
}
