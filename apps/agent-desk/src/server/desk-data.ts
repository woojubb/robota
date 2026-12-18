/**
 * The one Durable Object that holds all data. It only hosts the store: SQLite storage under it, the
 * store's methods over RPC, and the daily retention alarm.
 */
import { DurableObject } from 'cloudflare:workers';

import type { IEnv } from './env';
import { STORE_METHODS, createStore, type IDeskStore, type TRow } from './store';

const DAY_MS = 86_400_000;

export class DeskData extends DurableObject<IEnv> {
  private readonly store: IDeskStore;

  constructor(ctx: DurableObjectState, env: IEnv) {
    super(ctx, env);
    const { storage } = ctx;
    this.store = createStore({
      all: (sql, ...params) => storage.sql.exec(sql, ...params).toArray() as TRow[],
      run: (sql, ...params) => void storage.sql.exec(sql, ...params).toArray(),
      transaction: (fn) => storage.transactionSync(fn),
    });
    void ctx.blockConcurrencyWhile(async () => {
      if ((await storage.getAlarm()) === null) await storage.setAlarm(Date.now() + DAY_MS);
    });
  }

  /** Runs one of the store's methods; the Worker's store is a stand-in that forwards here. */
  call(method: string, args: unknown[]): unknown {
    if (!(STORE_METHODS as readonly string[]).includes(method)) throw new Error('unknown method');
    return (this.store[method as keyof IDeskStore] as (...a: unknown[]) => unknown)(...args);
  }

  override async alarm(): Promise<void> {
    this.store.sweep(Date.now());
    await this.ctx.storage.setAlarm(Date.now() + DAY_MS);
  }
}
