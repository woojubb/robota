/** Brings the tables of a database up to what the code needs, one step after another. */
import { numberOf, type ISql } from '../sql.js';
import { coreTables, type IObjectPart } from './core.js';

/** The statements of each step. A step is never changed, only followed by another. */
export type TSteps = readonly (readonly string[])[];

/**
 * Takes the steps that are not done, each in a transaction of its own with the note that it was, so a later
 * one that fails leaves the earlier in place. Refuses tables that a newer version made.
 */
export function takeSteps(
  sql: ISql,
  steps: TSteps,
  done: number,
  note: (done: number) => void,
): void {
  if (done > steps.length)
    throw new Error(`These tables were written by a newer version (step ${done})`);
  for (let step = done; step < steps.length; step += 1)
    sql.transaction(() => {
      for (const statement of steps[step] ?? []) sql.run(statement);
      note(step + 1);
    });
}

const STEPS = 'CREATE TABLE steps (part TEXT PRIMARY KEY, done INTEGER NOT NULL) WITHOUT ROWID';

/** Whether an object was opened: only that makes its first tables, so one that nobody uses stays empty. */
export function hasObjectTables(sql: ISql): boolean {
  return sql.all("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'").length > 0;
}

/** Opens an object, or brings one up that was opened before: the tables of the core, then those of its parts. */
export function bringObjectUp(
  sql: ISql,
  lists: readonly string[],
  parts: readonly IObjectPart[],
): void {
  if (!hasObjectTables(sql))
    sql.transaction(() => {
      sql.run(STEPS);
      for (const statement of coreTables(lists)) sql.run(statement);
    });
  const known = new Map(parts.map(({ name, tables = [] }) => [name, tables.length]));
  const recorded = sql.all('SELECT part, done FROM steps');
  for (const row of recorded) {
    const name = String(row['part']);
    const length = known.get(name);
    if (length === undefined || numberOf(row, 'done') > length)
      throw new Error(`These tables were written by a newer version (part ${name})`);
  }
  const doneByPart = new Map(recorded.map((row) => [String(row['part']), numberOf(row, 'done')]));
  for (const { name, tables = [] } of parts) {
    takeSteps(sql, tables, doneByPart.get(name) ?? 0, (count) =>
      sql.run(
        'INSERT INTO steps (part, done) VALUES (?, ?) ON CONFLICT (part) DO UPDATE SET done = excluded.done',
        name,
        count,
      ),
    );
  }
}
