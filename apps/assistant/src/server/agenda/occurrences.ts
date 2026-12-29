/** The moments entries were or will be spoken of, as rows. */
import type { ISql, TRow } from '@robota-sdk/service-kit';

import type { TOwnOutcome } from '../person/ports';
import type { IEntry } from './entries';
import { FREQUENT } from './schema';

export interface IOccurrence {
  id: string;
  entry: string;
  dueAt: number;
  eventAt: number;
  state: 'preparing' | 'prepared' | 'told' | 'done' | 'missed';
  toldAt: number | null;
  /** Its time has come and its result has not: it is told when that comes, or then without one. */
  waitUntil: number | null;
  text: string | null;
  sources: { title: string; url: string }[] | null;
  /** The turn it was prepared in, and the memories it rests on. */
  turn: string | null;
  used: string[] | null;
  /** What a briefing spoke of when its preparation began. */
  sight: string | null;
  memoryRev: number | null;
}

const text = (value: unknown) => (value === null || value === undefined ? null : String(value));
const number = (value: unknown) => (value === null || value === undefined ? null : Number(value));
const list = (value: unknown) => (value === null ? null : (JSON.parse(String(value)) as unknown));
/** What a run brought. It goes as soon as it was told, or will not be. */
const NOTHING_KEPT = 'text = NULL, sources = NULL, turn = NULL, used = NULL, sight = NULL';

function occurrenceOf(row: TRow): IOccurrence {
  return {
    id: String(row['id']),
    entry: String(row['entry']),
    dueAt: Number(row['due_at']),
    eventAt: Number(row['event_at']),
    state: row['state'] as IOccurrence['state'],
    toldAt: number(row['told_at']),
    waitUntil: number(row['wait_until']),
    text: text(row['text']),
    sources: list(row['sources']) as IOccurrence['sources'],
    turn: text(row['turn']),
    used: list(row['used']) as IOccurrence['used'],
    sight: text(row['sight']),
    memoryRev: number(row['memory_rev']),
  };
}

/** An entry as it stood, at one moment: the same again after its title or time was changed is another one. */
export function occurrenceId(entry: IEntry, dueAt: number): string {
  return `${entry.id}-${dueAt.toString(36)}-${entry.updatedAt.toString(36)}`;
}

export const entryOfOccurrence = (id: string): string => id.split('-').slice(0, -2).join('-');

export function createOccurrences(sql: ISql, onTold: () => void) {
  return {
    waitUntil: () => number(sql.all(FREQUENT.waitUntil)[0]?.['at']) ?? undefined,
    waitedFor: (now: number) => sql.all(FREQUENT.waitedFor, now).map((row) => String(row['id'])),
    get(id: string): IOccurrence | undefined {
      const row = sql.all('SELECT * FROM occurrences WHERE id = ?', id)[0];
      return row && occurrenceOf(row);
    },
    of: (entry: string) =>
      sql.all('SELECT * FROM occurrences WHERE entry = ? ORDER BY due_at', entry).map(occurrenceOf),
    lastTold(entry: string): IOccurrence | undefined {
      const row = sql.all(
        "SELECT * FROM occurrences WHERE entry = ? AND state IN ('told', 'done') ORDER BY due_at DESC LIMIT 1",
        entry,
      )[0];
      return row && occurrenceOf(row);
    },
    wasToldSince: (entry: string, at: number) =>
      sql.all(
        "SELECT 1 FROM occurrences WHERE entry = ? AND told_at >= ? AND state = 'told' LIMIT 1",
        entry,
        at,
      ).length > 0,
    startPreparing(
      made: { id: string; entry: string; dueAt: number; eventAt: number },
      from: { sight: string | null; memory: number },
    ): void {
      sql.run(
        `INSERT INTO occurrences (id, entry, due_at, event_at, state, sight, memory_rev)
          VALUES (?, ?, ?, ?, 'preparing', ?, ?) ON CONFLICT (id) DO NOTHING`,
        made.id,
        made.entry,
        made.dueAt,
        made.eventAt,
        from.sight,
        from.memory,
      );
      sql.run('UPDATE agenda SET prepare_at = NULL WHERE id = ?', made.entry);
    },
    /** Keeps what a run brought, or that it brought nothing. False: nobody waits for it any more. */
    keepPrepared(id: string, outcome: TOwnOutcome): boolean {
      const brought = 'failed' in outcome ? undefined : outcome;
      const asList = (value: unknown) => (value ? JSON.stringify(value) : null);
      return (
        sql.all(
          `UPDATE occurrences SET state = 'prepared', text = ?, sources = ?, turn = ?, used = ?
            WHERE id = ? AND state = 'preparing' RETURNING id`,
          brought?.text ?? null,
          asList(brought?.sources),
          brought?.turn ?? null,
          asList(brought?.used),
          id,
        ).length === 1
      );
    },
    waitFor: (id: string, until: number) =>
      sql.run('UPDATE occurrences SET wait_until = ? WHERE id = ?', until, id),
    /**
     * The guard that something is told once: true for whoever turned it into `told`. Its words stand in the
     * conversation from then on and are not kept twice.
     */
    markTold(made: Pick<IOccurrence, 'id' | 'entry' | 'dueAt' | 'eventAt'>, now: number): boolean {
      const changed = sql.all(
        `INSERT INTO occurrences (id, entry, due_at, event_at, state, told_at) VALUES (?, ?, ?, ?, 'told', ?)
          ON CONFLICT (id) DO UPDATE SET state = 'told', told_at = excluded.told_at, wait_until = NULL, ${NOTHING_KEPT}
          WHERE state NOT IN ('told', 'done') RETURNING id`,
        made.id,
        made.entry,
        made.dueAt,
        made.eventAt,
        now,
      );
      if (changed.length === 1) onTold();
      return changed.length === 1;
    },
    finish: (id: string) =>
      sql.run("UPDATE occurrences SET state = 'done' WHERE id = ? AND state = 'told'", id),
    /** It was not done after all: what was put off refers to it. */
    unfinish: (id: string) =>
      sql.run("UPDATE occurrences SET state = 'told' WHERE id = ? AND state = 'done'", id),
    /** What was being prepared for this entry is not told any more. */
    missPrepared: (entry: string, except = '') =>
      sql.run(
        `UPDATE occurrences SET state = 'missed', wait_until = NULL, ${NOTHING_KEPT}
          WHERE entry = ? AND id <> ? AND state IN ('preparing', 'prepared')`,
        entry,
        except,
      ),
    /** The same for what is still to come; one whose time has passed already is told all the same. */
    missUpcoming: (entry: string) =>
      sql.run(
        `UPDATE occurrences SET state = 'missed', ${NOTHING_KEPT}
          WHERE entry = ? AND state IN ('preparing', 'prepared') AND wait_until IS NULL`,
        entry,
      ),
  };
}
export type TOccurrences = ReturnType<typeof createOccurrences>;
