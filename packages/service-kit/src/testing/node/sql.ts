import { DatabaseSync } from 'node:sqlite';

import type { ISql, TRow, TSqlValue } from '../../sql.js';

/** SQLite on `node:sqlite` behind the SQL port. */
export function nodeSql(): { sql: ISql; db: DatabaseSync } {
  const db = new DatabaseSync(':memory:');
  let depth = 0;
  const sql: ISql = {
    all: (statement, ...params) => db.prepare(statement).all(...(params as TSqlValue[])) as TRow[],
    run: (statement, ...params) => void db.prepare(statement).run(...(params as TSqlValue[])),
    transaction: (fn) => {
      const name = `s${depth}`;
      db.exec(depth === 0 ? 'BEGIN' : `SAVEPOINT ${name}`);
      depth += 1;
      try {
        const result = fn();
        depth -= 1;
        db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${name}`);
        return result;
      } catch (error) {
        depth -= 1;
        db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${name}`);
        throw error;
      }
    },
  };
  return { sql, db };
}
