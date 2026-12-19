/** The tables of the agenda, and the questions asked of them all the time. */

export const TABLES = [
  [
    `CREATE TABLE agenda (id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('remind','appointment','look','todo','briefing')), title TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('open','done','gone')), on_date TEXT, at_time TEXT,
      every TEXT CHECK (every IN ('day','weekday','week','month','year')), days TEXT,
      lead_minutes INTEGER NOT NULL DEFAULT 0, happens_at INTEGER, speaks_at INTEGER, speaks_of INTEGER,
      again_at INTEGER, again_of TEXT, prepare_at INTEGER, wake_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, gone_at INTEGER)`,
    `CREATE UNIQUE INDEX agenda_briefing ON agenda (kind) WHERE kind = 'briefing'`,
    'CREATE INDEX agenda_wake ON agenda (wake_at) WHERE wake_at IS NOT NULL',
    'CREATE INDEX agenda_prepare ON agenda (prepare_at) WHERE prepare_at IS NOT NULL',
    `CREATE INDEX agenda_open ON agenda (happens_at) WHERE state = 'open'`,
    `CREATE TABLE occurrences (id TEXT PRIMARY KEY, entry TEXT NOT NULL, due_at INTEGER NOT NULL, event_at INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('preparing','prepared','told','done','missed')), told_at INTEGER,
      wait_until INTEGER, text TEXT, sources TEXT, turn TEXT, used TEXT, sight TEXT, memory_rev INTEGER)`,
    'CREATE INDEX occurrences_entry ON occurrences (entry, due_at)',
    'CREATE INDEX occurrences_wait ON occurrences (wait_until) WHERE wait_until IS NOT NULL',
    'CREATE TABLE agenda_offer (one INTEGER PRIMARY KEY CHECK (one = 1), at INTEGER)',
  ],
] as const;

/** What every wake and every look at the line under the input box reads: each must find its rows by an index. */
export const FREQUENT = {
  wakeAt: 'SELECT MIN(wake_at) AS at FROM agenda WHERE wake_at IS NOT NULL',
  waitUntil: 'SELECT MIN(wait_until) AS at FROM occurrences WHERE wait_until IS NOT NULL',
  prepareAt: 'SELECT MIN(prepare_at) AS at FROM agenda WHERE prepare_at IS NOT NULL',
  due: 'SELECT id FROM agenda WHERE wake_at IS NOT NULL AND wake_at <= ? ORDER BY wake_at',
  waitedFor: 'SELECT id FROM occurrences WHERE wait_until IS NOT NULL AND wait_until <= ?',
  toPrepare:
    'SELECT * FROM agenda WHERE prepare_at IS NOT NULL AND prepare_at <= ? ORDER BY prepare_at',
  next: `SELECT title, happens_at FROM agenda WHERE state = 'open' AND happens_at > ? AND kind <> 'briefing' ORDER BY happens_at LIMIT 1`,
} as const;
