/** SQLite inside a Durable Object behind the SQL port. */
import type { ISql, TRow, TSqlValue } from './sql.js';

/** What it needs of `ctx.storage`, spelled out so nothing here depends on the types of a runtime. */
export interface IDurableSqlStorage {
  sql: { exec(sql: string, ...params: TSqlValue[]): { toArray(): object[] } };
  transactionSync<T>(fn: () => T): T;
}

export function durableSql(storage: IDurableSqlStorage): ISql {
  return {
    all: (sql, ...params) => storage.sql.exec(sql, ...params).toArray() as TRow[],
    run: (sql, ...params) => void storage.sql.exec(sql, ...params).toArray(),
    transaction: (fn) => storage.transactionSync(fn),
  };
}
