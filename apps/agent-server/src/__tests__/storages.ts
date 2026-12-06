import { DatabaseSync } from 'node:sqlite';

import { MemoryStorage } from '../adapters/storage/memory.js';
import { SqliteStorage, type ISqlExecutor, type TSqlValue } from '../adapters/storage/sqlite.js';
import type { IRecordStorage } from '../application/ports.js';

export function sqliteStorage(): SqliteStorage {
  const db = new DatabaseSync(':memory:');
  const executor: ISqlExecutor = {
    all: (sql, ...params) =>
      db.prepare(sql).all(...(params as TSqlValue[])) as Record<string, TSqlValue>[],
    run: (sql, ...params) => void db.prepare(sql).run(...(params as TSqlValue[])),
    transaction: (fn) => {
      db.exec('BEGIN');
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

export const STORAGES: [string, () => IRecordStorage][] = [
  ['memory', () => new MemoryStorage()],
  ['sqlite', sqliteStorage],
];
