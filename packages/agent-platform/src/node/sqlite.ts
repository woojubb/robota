import { DatabaseSync } from 'node:sqlite';

import { SqliteStorage, type ISqlExecutor, type TSqlValue } from '../adapters/storage/sqlite.js';

/** SQLite on a Node host: a file path for a durable local server, or `:memory:`. */
export function createNodeSqliteStorage(path: string): SqliteStorage {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  const executor: ISqlExecutor = {
    all: (sql, ...params) =>
      db.prepare(sql).all(...(params as TSqlValue[])) as Record<string, TSqlValue>[],
    run: (sql, ...params) => void db.prepare(sql).run(...(params as TSqlValue[])),
    transaction: (fn) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return new SqliteStorage(executor);
}
