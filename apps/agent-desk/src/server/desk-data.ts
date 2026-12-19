/**
 * The one Durable Object that holds all data. It only hosts the store: SQLite storage under it, the
 * store's methods over RPC, and the daily retention alarm.
 */
import { DurableObject } from 'cloudflare:workers';

import type { TRow } from '@robota-sdk/service-kit';

import { STORE_METHODS, createStore, type IDeskStore } from './store';

const DAY_MS = 86_400_000;

export class DeskData extends DurableObject<object> {
  private readonly store: IDeskStore;

  constructor(ctx: DurableObjectState, env: object) {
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

  /**
   * Puts the data back as it was at a time (the platform keeps thirty days of it). The change applies when
   * the object next starts, which it is made to do a moment after the answer; the answer holds the bookmark
   * that undoes it.
   */
  async restore(target: { at: number } | { bookmark: string }): Promise<{ undo: string }> {
    const { storage } = this.ctx;
    const bookmark =
      'bookmark' in target ? target.bookmark : await storage.getBookmarkForTime(target.at);
    const undo = await storage.onNextSessionRestoreBookmark(bookmark);
    this.ctx.waitUntil(
      new Promise<void>((resolve) =>
        setTimeout(() => {
          try {
            this.ctx.abort('restore');
          } catch {
            // Aborting ends this call by throwing; the object is restarted all the same.
          }
          resolve();
        }, 500),
      ),
    );
    return { undo };
  }

  override async alarm(): Promise<void> {
    this.store.sweep(Date.now());
    await this.ctx.storage.setAlarm(Date.now() + DAY_MS);
  }
}
