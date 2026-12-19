/** The tables of the directory, brought up one step after another. */
import { numberOf, SIGN_IN_SCHEMA, type ISql } from '@robota-sdk/service-kit';

/** A step is never changed, only followed by another, and raises `SCHEMA_VERSION`. */
export const DIRECTORY_STEPS: readonly (readonly string[])[] = [
  [
    ...SIGN_IN_SCHEMA,
    // `end_user` is what the platform knows the person by. `opened`: their object has what it needs.
    `CREATE TABLE people (id TEXT PRIMARY KEY, end_user TEXT NOT NULL UNIQUE, email TEXT NOT NULL UNIQUE,
      locale TEXT NOT NULL, zone TEXT NOT NULL, opened INTEGER NOT NULL DEFAULT 0, joined_at INTEGER NOT NULL,
      wake_at INTEGER, knock_at INTEGER NOT NULL DEFAULT 0, knocks INTEGER NOT NULL DEFAULT 0)`,
    'CREATE INDEX people_wake ON people (wake_at) WHERE wake_at IS NOT NULL',
    'CREATE TABLE holds (run TEXT PRIMARY KEY, day TEXT NOT NULL, units INTEGER NOT NULL, searches INTEGER NOT NULL, settled INTEGER NOT NULL DEFAULT 0)',
    'CREATE INDEX holds_day ON holds (day)',
    'CREATE TABLE days (day TEXT NOT NULL, what TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, what)) WITHOUT ROWID',
    // Digests of addresses that want no letters.
    'CREATE TABLE letter_stops (address TEXT PRIMARY KEY, at INTEGER NOT NULL)',
    "CREATE TABLE errands (what TEXT NOT NULL, person TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '', asked INTEGER NOT NULL DEFAULT 1, try_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (what, person, detail)) WITHOUT ROWID",
    'CREATE INDEX errands_due ON errands (try_at)',
    // Both ids of people who have left, for what arrives late and in case the platform has to be asked again.
    'CREATE TABLE gone (person TEXT PRIMARY KEY, end_user TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID',
  ],
];

export function bringDirectoryUp(sql: ISql): void {
  sql.run('CREATE TABLE IF NOT EXISTS steps (done INTEGER NOT NULL)');
  const done = sql.all('SELECT done FROM steps')[0];
  if (!done) sql.run('INSERT INTO steps (done) VALUES (0)');
  for (let step = numberOf(done ?? {}, 'done'); step < DIRECTORY_STEPS.length; step += 1)
    sql.transaction(() => {
      for (const statement of DIRECTORY_STEPS[step] ?? []) sql.run(statement);
      sql.run('UPDATE steps SET done = ?', step + 1);
    });
}
