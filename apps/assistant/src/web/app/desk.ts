/**
 * What the screens share: everything of the person the page knows, kept up to date by the server's
 * changes, and the few things a screen can ask of it. The provider in `app/` fills it.
 */
import { createContext, useContext } from 'react';

import type {
  IEntryInput,
  IEntryView,
  IItem,
  IMemoryView,
  IProfile,
  ITurnView,
} from '../../shared/contract';
import type { TCall } from './client';

export interface IDesk {
  person: string;
  profile: IProfile;
  /** The conversation, the oldest first. */
  items: readonly IItem[];
  more: boolean;
  turn?: ITurnView;
  next?: { title: string; at: string };
  entries: readonly IEntryView[];
  memories: readonly IMemoryView[];
  pushKey: string;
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
  /** The session is gone; the page goes back to signing in. */
  signedOut(): void;
}

export const DeskContext = createContext<(IDesk & IDeskActions) | undefined>(undefined);
export function useDesk(): IDesk & IDeskActions {
  const desk = useContext(DeskContext);
  if (!desk) throw new Error('useDesk is for screens inside the desk');
  return desk;
}
