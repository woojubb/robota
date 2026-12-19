/** Brings the tables of a person's object up to what the parts need, one step after another. */
import type { ISql } from '@robota-sdk/service-kit';

import { CORE_TABLES } from './core';
import type { IFeature } from './feature';

const STEPS = 'CREATE TABLE steps (part TEXT PRIMARY KEY, done INTEGER NOT NULL) WITHOUT ROWID';

export function hasTables(sql: ISql): boolean {
  return sql.all("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'").length > 0;
}

/**
 * Only opening makes the first tables, so an object nobody signed in to stays empty. A step of a part is
 * taken once, in its own transaction, so a later one that fails leaves the earlier in place.
 */
export function bringUp(sql: ISql, features: readonly IFeature[]): void {
  if (!hasTables(sql))
    sql.transaction(() => {
      sql.run(STEPS);
      for (const statement of CORE_TABLES) sql.run(statement);
    });
  for (const { name, tables = [] } of features) {
    const done = Number(sql.all('SELECT done FROM steps WHERE part = ?', name)[0]?.['done'] ?? 0);
    for (let step = done; step < tables.length; step += 1)
      sql.transaction(() => {
        for (const statement of tables[step] ?? []) sql.run(statement);
        sql.run(
          'INSERT INTO steps (part, done) VALUES (?, ?) ON CONFLICT (part) DO UPDATE SET done = excluded.done',
          name,
          step + 1,
        );
      });
  }
}
