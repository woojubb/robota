/**
 * Cloudflare bindings for the kit, written against the shape of the runtime objects rather than its
 * libraries, so this entry stays platform-neutral and dependency-free. A Durable Object with SQLite
 * storage becomes a data host; a Durable Object or service binding becomes a `fetch` for links and
 * dispatchers.
 */
import { SqliteStorage, type ISqlExecutor, type TSqlValue } from '../adapters/storage/sqlite.js';
import { createDataHost, type IDataHostOptions } from '../hosts/split.js';
import { createSerialQueue } from '../kernel/serial.js';

/** The part of a SQLite-backed Durable Object's `ctx.storage` the kit uses. */
export interface IDurableObjectSqlStorage {
  sql: { exec(query: string, ...bindings: TSqlValue[]): { toArray(): Record<string, unknown>[] } };
  /** In a SQLite-backed object it covers `sql.exec` and rolls back when the closure throws. */
  transaction<T>(closure: () => Promise<T>): Promise<T>;
}

/** Anything with a `fetch(request)`: a Durable Object stub, a container stub or a service binding. */
export interface IFetcher {
  fetch(request: Request): Promise<Response>;
}

export function createDurableObjectSqlExecutor(storage: IDurableObjectSqlStorage): ISqlExecutor {
  const serial = createSerialQueue();
  return {
    all: (sql, ...params) =>
      storage.sql.exec(sql, ...params).toArray() as Record<string, TSqlValue>[],
    run: (sql, ...params) => void storage.sql.exec(sql, ...params).toArray(),
    transaction: (fn) => serial(() => storage.transaction(fn)),
  };
}

/** A data host whose records live in a Durable Object's SQLite storage. */
export function createDurableObjectDataHost(
  storage: IDurableObjectSqlStorage,
  options: Omit<IDataHostOptions, 'storage'>,
): ReturnType<typeof createDataHost> {
  return createDataHost({
    ...options,
    storage: new SqliteStorage(createDurableObjectSqlExecutor(storage)),
  });
}

/** A `fetch` that goes through a binding, for `httpDataLink` and `HttpDispatcher`. */
export function fetchThrough(fetcher: IFetcher): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) =>
    fetcher.fetch(new Request(input, init))) as typeof fetch;
}
