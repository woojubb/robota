import { DatabaseSync } from 'node:sqlite';

import { SqliteStorage, type ISqlExecutor, type TSqlValue } from '../adapters/storage/sqlite.js';
import { createSerialQueue } from '../kernel/serial.js';

/** SQLite on `node:sqlite`: a file path for a durable server, or `:memory:`. One writer at a time. */
export function createNodeSqliteStorage(path: string): SqliteStorage {
  const db = new DatabaseSync(path);
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  const serial = createSerialQueue();
  const executor: ISqlExecutor = {
    all: (sql, ...params) =>
      db.prepare(sql).all(...(params as TSqlValue[])) as Record<string, TSqlValue>[],
    run: (sql, ...params) => void db.prepare(sql).run(...(params as TSqlValue[])),
    transaction: (fn) =>
      serial(async () => {
        db.exec('BEGIN IMMEDIATE');
        try {
          const result = await fn();
          db.exec('COMMIT');
          return result;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      }),
  };
  return new SqliteStorage(executor);
}
