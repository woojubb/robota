/**
 * The one Durable Object that holds all data. It only hosts the store: SQLite storage under it, the
 * store's methods over RPC, and the retention and run-deletion alarm.
 */
import { DurableObject } from 'cloudflare:workers';
import { PlatformClient } from '@robota-sdk/agent-platform/client';

import { durableSql } from '@robota-sdk/service-kit';

import { cleanRunDeletions } from './run-cleanup';
import { STORE_METHODS, createStore, type IDeskStore } from './store';

const DAY_MS = 86_400_000;
interface IPlatformEnv {
  PLATFORM_URL: string;
  PLATFORM_KEY: string;
}

export class DeskData extends DurableObject<IPlatformEnv> {
  private readonly store: IDeskStore;
  private readonly platform: PlatformClient;
  private lastSweep = 0;

  constructor(ctx: DurableObjectState, env: IPlatformEnv) {
    super(ctx, env);
    const { storage } = ctx;
    this.store = createStore(durableSql(storage));
    this.platform = new PlatformClient({ baseUrl: env.PLATFORM_URL, token: env.PLATFORM_KEY });
    void ctx.blockConcurrencyWhile(() => this.schedule());
  }

  /** Runs one of the store's methods; the Worker's store is a stand-in that forwards here. */
  async call(method: string, args: unknown[]): Promise<unknown> {
    if (!(STORE_METHODS as readonly string[]).includes(method)) throw new Error('unknown method');
    const result = (this.store[method as keyof IDeskStore] as (...a: unknown[]) => unknown)(
      ...args,
    );
    if (
      method === 'deleteAccount' ||
      method === 'deleteAgent' ||
      method === 'deleteConversation' ||
      method === 'operatorDeleteConversation' ||
      method === 'finishRunSubmission'
    )
      await this.schedule();
    return result;
  }

  private async schedule(): Promise<void> {
    const now = Date.now();
    const next = Math.max(
      now + 1_000,
      Math.min(now + DAY_MS, this.store.nextRunDeletionAt() ?? Infinity),
    );
    const scheduled = await this.ctx.storage.getAlarm();
    if (scheduled === null || scheduled <= now || scheduled > next)
      await this.ctx.storage.setAlarm(next);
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
    try {
      const now = Date.now();
      if (now - this.lastSweep >= DAY_MS) {
        this.store.sweep(now);
        this.lastSweep = now;
      }
      await cleanRunDeletions(
        {
          dueRunDeletions: async (now, limit) => this.store.dueRunDeletions(now, limit),
          ackRunDeletion: async (id) => this.store.ackRunDeletion(id),
          retryRunDeletion: async (id, at) => this.store.retryRunDeletion(id, at),
        },
        this.platform,
        () => Date.now(),
        (event, detail) => console.log(JSON.stringify({ event, ...detail })),
      );
    } finally {
      await this.schedule();
    }
  }
}
