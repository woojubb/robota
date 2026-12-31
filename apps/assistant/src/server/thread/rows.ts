/**
 * The rows of the conversation, and an item as the page sees it. A row holds only which cards and memories
 * belong to it; what they say now is looked up when it is read.
 */
import { numberOf, textOf, type TRow } from '@robota-sdk/service-kit';

import type { IItem, TCard, TCause } from '../../shared/contract';
import type { IHistoryEntry, IPorts, TCardRef } from '../person/ports';

export const THREAD_TABLES = [
  [
    `CREATE TABLE thread (pos INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, rev INTEGER NOT NULL,
      who TEXT NOT NULL CHECK (who IN ('person', 'assistant', 'gone')), cause TEXT NOT NULL, text TEXT NOT NULL,
      extra TEXT NOT NULL DEFAULT '{}', turn TEXT, hushed INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL,
      gone_at INTEGER)`,
    'CREATE INDEX thread_rev ON thread (rev)',
    'CREATE INDEX thread_turn ON thread (turn) WHERE turn IS NOT NULL',
    "CREATE INDEX thread_waiting ON thread (pos) WHERE who = 'person' AND turn IS NULL",
    'CREATE INDEX thread_gone ON thread (gone_at) WHERE gone_at IS NOT NULL',
    `CREATE TABLE cards (kind TEXT NOT NULL, ref TEXT NOT NULL, pos INTEGER NOT NULL,
      PRIMARY KEY (kind, ref, pos)) WITHOUT ROWID`,
    'CREATE INDEX cards_pos ON cards (pos)',
    'CREATE TABLE hushed (turn TEXT PRIMARY KEY) WITHOUT ROWID',
  ],
] as const;

/** What an item has beside its words. */
export interface IExtra {
  /** Keep the date for the person and local form selection only. */
  readingDate?: true;
  used?: string[];
  noted?: string[];
  sources?: { title: string; url: string }[];
  cards?: TCardRef[];
  cut?: true;
  notOnAgenda?: true;
  unchanged?: true;
  undelivered?: true;
}

export const extraOf = (row: TRow): IExtra => JSON.parse(textOf(row, 'extra')) as IExtra;

/** What an item has to be shown again for when it changes. */
export function mentions(extra: IExtra): { kind: 'entry' | 'action' | 'mcp' | 'memory'; ref: string }[] {
  return [
    ...(extra.cards ?? []).flatMap((card) =>
      card.kind === 'push' || card.kind === 'reading' ? [] : [{ kind: card.kind, ref: card.id }],
    ),
    ...[...(extra.used ?? []), ...(extra.noted ?? [])].map((ref) => ({
      kind: 'memory' as const,
      ref,
    })),
  ];
}

function cardOf(ref: TCardRef, ports: IPorts): TCard | undefined {
  if (ref.kind === 'push' || ref.kind === 'reading') return ref;
  if (ref.kind === 'entry') return ports.agenda.card(ref.id, ref.occurrence);
  if (ref.kind === 'mcp') {
    const approval = ports.mcpApprovals.view(ref.id);
    return approval && { kind: 'mcp', approval };
  }
  const action = ports.actions.view(ref.id);
  return action && { kind: 'action', action };
}

export function itemOf(row: TRow, ports: IPorts): IItem {
  const item: IItem = {
    pos: numberOf(row, 'pos'),
    id: textOf(row, 'id'),
    who: row['who'] as IItem['who'],
    cause: row['cause'] as TCause,
    text: textOf(row, 'text'),
    at: new Date(numberOf(row, 'at')).toISOString(),
  };
  if (item.who === 'gone') return item;
  const { used = [], noted = [], cards = [], readingDate: _readingDate, ...rest } = extraOf(row);
  const named = { used: ports.memory.named(used), noted: ports.memory.named(noted) };
  const shown = cards.flatMap((ref) => cardOf(ref, ports) ?? []);
  return {
    ...item,
    ...rest,
    ...(row['turn'] === null ? {} : { turn: textOf(row, 'turn') }),
    ...(named.used.length > 0 ? { used: named.used } : {}),
    ...(named.noted.length > 0 ? { noted: named.noted } : {}),
    ...(shown.length > 0 ? { cards: shown } : {}),
  };
}

/** The app's own words about what happened; nothing a model wrote has such a cause. */
const REPORTS: readonly TCause[] = ['notice', 'reminder'];

export function saidOf(row: TRow): IHistoryEntry & { pos: number } {
  return {
    pos: numberOf(row, 'pos'),
    role: row['who'] === 'person' ? 'user' : 'assistant',
    text: textOf(row, 'text'),
    at: numberOf(row, 'at'),
    ...(REPORTS.includes(row['cause'] as TCause) ? { report: true } : {}),
  };
}
