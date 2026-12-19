/**
 * The wiki over a store that answers at once: each change is one step, so a host commits it together with
 * whatever else it writes about the same event.
 */
import { filed, forgotten, readied, type IRememberInput, type IRememberResult } from './rules.js';

import type { IWikiChange, TForgetTarget } from './rules.js';
import type { IKnowledgeStoreSync, IWikiPage } from './types.js';

export interface IKnowledgeWikiSyncOptions {
  readonly store: IKnowledgeStoreSync;
  /** Whether a statement, a title or a reference may not be kept: how strict that is, is the host's. */
  readonly refuses: (text: string) => boolean;
  readonly now: () => Date;
  /** An id no claim of this wiki ever had, also over a restart. */
  readonly newId: () => string;
}

export class KnowledgeWikiSync {
  constructor(private readonly options: IKnowledgeWikiSyncOptions) {}

  private carryOut(change: IWikiChange): void {
    const { store } = this.options;
    for (const page of change.put) store.putPage(page);
    for (const id of change.drop ?? []) store.deletePage(id);
    if (change.keeps !== undefined) store.rewriteLog(change.keeps);
    store.appendLog(change.entry);
  }

  /** Files a claim on its page, or throws a `WikiRefusedError` before anything is written. */
  remember(raw: IRememberInput): IRememberResult {
    const { store, refuses, newId, now } = this.options;
    const input = readied(raw, refuses);
    const { result, change } = filed(
      store.getPage(input.pageId),
      input,
      newId(),
      now().toISOString(),
    );
    if (change !== undefined) this.carryOut(change);
    return result;
  }

  /** Takes claims out of the pages and out of the log. Returns how many there were. */
  forget(target: TForgetTarget): number {
    const { store, now } = this.options;
    const { claims, change } = forgotten(store.listPages(), target, now().toISOString());
    if (change !== undefined) this.carryOut(change);
    return claims;
  }

  pages(): readonly IWikiPage[] {
    return this.options.store.listPages();
  }
}
