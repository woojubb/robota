/** The entries of the agenda as rows. */
import type { ISql, TRow } from '@robota-sdk/service-kit';

import { LIMITS, type IEntryView, type IRepeat } from '../../shared/contract';
import { FREQUENT } from './schema';

export const DAY_MS = 86_400_000;

export interface IEntry {
  id: string;
  kind: IEntryView['kind'];
  title: string;
  state: IEntryView['state'];
  /** The day a todo is for, or the day a repeat starts. What comes once has only its moment. */
  date: string | null;
  /** The wall clock of a repeat. */
  time: string | null;
  repeat: IRepeat | null;
  leadMinutes: number;
  /** The next time it happens; of something that comes once, also when that has passed. */
  happensAt: number | null;
  /** The next time it is spoken of, and the time it then speaks of. */
  speaksAt: number | null;
  speaksOf: number | null;
  /** Put off until then, and what was put off. */
  againAt: number | null;
  againOf: string | null;
  /** When to begin to prepare what it will say. */
  prepareAt: number | null;
  createdAt: number;
  /** Moves with what people change, not with time passing. */
  updatedAt: number;
  goneAt: number | null;
}

const text = (value: unknown) => (value === null || value === undefined ? null : String(value));
const number = (value: unknown) => (value === null || value === undefined ? null : Number(value));

function entryOf(row: TRow): IEntry {
  return {
    id: String(row['id']),
    kind: row['kind'] as IEntry['kind'],
    title: String(row['title']),
    state: row['state'] as IEntry['state'],
    date: text(row['on_date']),
    time: text(row['at_time']),
    repeat:
      row['every'] === null
        ? null
        : {
            every: row['every'] as IRepeat['every'],
            ...(row['days'] === null ? {} : { days: String(row['days']).split(',').map(Number) }),
          },
    leadMinutes: Number(row['lead_minutes']),
    happensAt: number(row['happens_at']),
    speaksAt: number(row['speaks_at']),
    speaksOf: number(row['speaks_of']),
    againAt: number(row['again_at']),
    againOf: text(row['again_of']),
    prepareAt: number(row['prepare_at']),
    createdAt: Number(row['created_at']),
    updatedAt: Number(row['updated_at']),
    goneAt: number(row['gone_at']),
  };
}

/** The next moment at which something has to happen with an entry, whoever looks. */
function wakeAt(entry: IEntry): number | null {
  if (entry.state === 'done') return null;
  if (entry.state === 'gone')
    return entry.goneAt === null || entry.kind === 'briefing' ? null : entry.goneAt + DAY_MS;
  const times = [entry.speaksAt, entry.againAt, entry.repeat ? entry.happensAt : null];
  const found = times.filter((at) => at !== null);
  return found.length > 0 ? Math.min(...found) : null;
}

export function createEntries(sql: ISql) {
  const one = (found: TRow[]) => (found[0] ? entryOf(found[0]) : undefined);

  return {
    get: (id: string) => one(sql.all('SELECT * FROM agenda WHERE id = ?', id)),
    briefing: () => one(sql.all("SELECT * FROM agenda WHERE kind = 'briefing'")),
    save(entry: IEntry): void {
      const { repeat } = entry;
      sql.run(
        `INSERT OR REPLACE INTO agenda (id, kind, title, state, on_date, at_time, every, days, lead_minutes, happens_at,
          speaks_at, speaks_of, again_at, again_of, prepare_at, wake_at, created_at, updated_at, gone_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        entry.id,
        entry.kind,
        entry.title,
        entry.state,
        entry.date,
        entry.time,
        repeat?.every ?? null,
        repeat?.days?.join(',') ?? null,
        entry.leadMinutes,
        entry.happensAt,
        entry.speaksAt,
        entry.speaksOf,
        entry.againAt,
        entry.againOf,
        entry.prepareAt,
        wakeAt(entry),
        entry.createdAt,
        entry.updatedAt,
        entry.goneAt,
      );
    },
    /** For good, with everything that was prepared or told of it. */
    drop(id: string): void {
      sql.run('DELETE FROM occurrences WHERE entry = ?', id);
      sql.run('DELETE FROM agenda WHERE id = ?', id);
    },
    putOff: (id: string, until: number) =>
      sql.run('UPDATE agenda SET wake_at = ? WHERE id = ?', until, id),

    all: () => sql.all('SELECT * FROM agenda ORDER BY created_at').map(entryOf),
    /** Open ones with a time that has not passed for more than a day, the soonest first. */
    timed: (now: number, limit = -1) =>
      sql
        .all(
          "SELECT * FROM agenda WHERE state = 'open' AND happens_at > ? ORDER BY happens_at LIMIT ?",
          now - DAY_MS,
          limit,
        )
        .map(entryOf),
    todos: (limit = -1) =>
      sql
        .all(
          "SELECT * FROM agenda WHERE state = 'open' AND happens_at IS NULL ORDER BY on_date IS NULL, on_date, created_at LIMIT ?",
          limit,
        )
        .map(entryOf),
    /**
     * Done or removed by somebody within a day, the latest first. A look that was told is over, and the
     * briefing is switched on and off in the settings.
     */
    recent: (now: number) =>
      sql
        .all(
          `SELECT * FROM agenda WHERE state <> 'open' AND updated_at > ? AND kind <> 'briefing'
            AND NOT (kind = 'look' AND state = 'done' AND happens_at <= ?) ORDER BY updated_at DESC, created_at DESC`,
          now - DAY_MS,
          now,
        )
        .map(entryOf),
    happening: (from: number, before: number) =>
      sql
        .all(
          "SELECT * FROM agenda WHERE state = 'open' AND happens_at >= ? AND happens_at < ? AND every IS NULL",
          from,
          before,
        )
        .map(entryOf),
    repeating: () =>
      sql.all("SELECT * FROM agenda WHERE state = 'open' AND every IS NOT NULL").map(entryOf),
    isFull: (now: number) =>
      Number(
        sql.all(
          "SELECT COUNT(*) AS n FROM agenda WHERE state = 'open' AND kind <> 'briefing' AND (happens_at > ? OR happens_at IS NULL)",
          now - DAY_MS,
        )[0]?.['n'],
      ) >= LIMITS.entries,
    /** An open entry that would say the same at the same time. */
    twin(entry: IEntry): IEntry | undefined {
      const found =
        entry.happensAt === null
          ? sql.all(
              "SELECT * FROM agenda WHERE state = 'open' AND happens_at IS NULL AND title = ?",
              entry.title,
            )
          : sql.all(
              "SELECT * FROM agenda WHERE state = 'open' AND happens_at = ? AND title = ?",
              entry.happensAt,
              entry.title,
            );
      const rhythm = JSON.stringify(entry.repeat);
      return found
        .map(entryOf)
        .find(
          (other) =>
            JSON.stringify(other.repeat) === rhythm &&
            (entry.happensAt !== null || other.date === entry.date),
        );
    },

    wakeAt: () => number(sql.all(FREQUENT.wakeAt)[0]?.['at']) ?? undefined,
    prepareAt: () => number(sql.all(FREQUENT.prepareAt)[0]?.['at']) ?? undefined,
    due: (now: number) => sql.all(FREQUENT.due, now).map((row) => String(row['id'])),
    toPrepare: (now: number) => sql.all(FREQUENT.toPrepare, now).map(entryOf),
    next(now: number): { title: string; at: number } | undefined {
      const row = sql.all(FREQUENT.next, now)[0];
      return row && { title: String(row['title']), at: Number(row['happens_at']) };
    },

    /** When the offer of notifications is to be made; `null` once it was. */
    offer(): number | null | undefined {
      const row = sql.all('SELECT at FROM agenda_offer')[0];
      return row && number(row['at']);
    },
    setOffer(at: number | null | undefined): void {
      sql.run('DELETE FROM agenda_offer');
      if (at !== undefined) sql.run('INSERT INTO agenda_offer (one, at) VALUES (1, ?)', at);
    },
  };
}
export type TEntries = ReturnType<typeof createEntries>;
