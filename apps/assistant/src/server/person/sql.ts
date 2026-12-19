import type { ISql, TRow } from '@robota-sdk/service-kit';

/** The object's own SQLite behind the port the parts are written against. */
export function durableSql(storage: DurableObjectStorage): ISql {
  return {
    all: (sql, ...params) => storage.sql.exec(sql, ...params).toArray() as TRow[],
    run: (sql, ...params) => void storage.sql.exec(sql, ...params).toArray(),
    transaction: (work) => storage.transactionSync(work),
  };
}
