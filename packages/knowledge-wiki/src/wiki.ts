/**
 * The knowledge wiki: what an agent may do to one principal's pages.
 *
 * - **Remember** files a claim on a page (creating the page when needed), refusing what the host does not
 *   want kept before anything is written, and retires a claim it supersedes rather than overwriting it.
 * - **Search** ranks pages by what their title and current claims share with the query, recent pages first
 *   among equals: at a personal scale an index read beats an embedding store.
 * - **Forget** removes matching claims from every page that holds them and leaves only a content-free
 *   log line, so a forgotten claim is never recalled again; what it removed is then handed to the
 *   host, which can reach the copies it keeps.
 * - **Lint** reports contradictions, stale claims, orphan pages and unlinked mentions.
 */
import { checked, type ILintReport } from './check.js';
import { rankByWords, type TRank } from './rank.js';
import { oneLine, renderPageForModel } from './render.js';
import {
  WikiRefusedError,
  filed,
  forgotten,
  isCurrent,
  linked,
  pageIdFor,
  readied,
  type IRememberInput,
  type IRememberResult,
  type IWikiChange,
  type TForgetTarget,
  type TWikiRefusal,
} from './rules.js';

import type {
  IForgetReach,
  IForgetReachReport,
  IKnowledgeStore,
  IWikiLogEntry,
  IWikiPage,
} from './types.js';

export interface ISearchHit {
  readonly page: IWikiPage;
  readonly score: number;
}

export interface IKnowledgeWikiOptions {
  readonly store: IKnowledgeStore;
  /** Whether a statement, a title or a reference may not be kept: how strict that is, is the host's. */
  readonly refuses: (text: string) => boolean;
  /** The error the host's own flow expects for a refusal; otherwise a `WikiRefusedError`. */
  readonly refusal?: (kind: TWikiRefusal, reason: string) => Error;
  /** How a search finds pages. Default: by whole words. */
  readonly rank?: TRank;
  readonly now?: () => Date;
  /** Claims on time-sensitive pages older than this are stale. Default 180 days. */
  readonly staleAfterMs?: number;
  /**
   * Where what a forget removed is handed afterwards, so a host can reach the copies of it that it
   * keeps (the conversations the wiki was filled from). Absent, a forget touches the wiki only.
   */
  readonly reach?: IForgetReach;
}

export interface IForgetResult {
  /** How many claims were removed. */
  readonly forgotten: number;
  /** What the host's reach did about its copies; absent when no reach is configured. */
  readonly conversations?: IForgetReachReport;
  /** The reach threw: the forget still stands, and the host's copies may still hold the text. */
  readonly reachFailed?: true;
}

const DEFAULT_STALE_MS = 180 * 24 * 60 * 60 * 1000;

export class KnowledgeWiki {
  private readonly store: IKnowledgeStore;
  private readonly now: () => Date;
  private sequence = 0;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: IKnowledgeWikiOptions) {
    this.store = options.store;
    this.now = options.now ?? (() => new Date());
  }

  private claimId(): string {
    this.sequence += 1;
    return `c${this.now().getTime().toString(36)}${this.sequence.toString(36)}`;
  }

  /** One write at a time: each reads pages before it puts them back, and two at once would lose one. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work).catch((error: unknown) => {
      const { refusal } = this.options;
      throw refusal !== undefined && error instanceof WikiRefusedError
        ? refusal(error.kind, error.message)
        : error;
    });
    this.tail = run.catch(() => undefined);
    return run;
  }

  private async carryOut(change: IWikiChange): Promise<void> {
    for (const page of change.put) await this.store.putPage(page);
    for (const id of change.drop ?? []) await this.store.deletePage(id);
    if (change.keeps !== undefined) await this.store.rewriteLog(change.keeps);
    await this.store.appendLog(change.entry);
  }

  async remember(raw: IRememberInput): Promise<IRememberResult> {
    return this.file(raw, this.options.refuses);
  }

  /** Files a claim judged by another check than the wiki's own, for a host that has a reason to. */
  protected file(
    raw: IRememberInput,
    refuses: (text: string) => boolean,
  ): Promise<IRememberResult> {
    return this.inTurn(async () => {
      const input = readied(raw, refuses);
      const existing = await this.store.getPage(input.pageId);
      const { result, change } = filed(existing, input, this.claimId(), this.now().toISOString());
      if (change !== undefined) await this.carryOut(change);
      return result;
    });
  }

  async read(id: string): Promise<IWikiPage | undefined> {
    return this.store.getPage(id);
  }

  async list(): Promise<readonly IWikiPage[]> {
    const pages = await this.store.listPages();
    return [...pages].sort((a, b) => a.title.localeCompare(b.title));
  }

  async search(query: string, limit = 5): Promise<readonly ISearchHit[]> {
    const pages = [...(await this.store.listPages())]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((page) => ({
        page,
        title: page.title,
        text: page.claims
          .filter(isCurrent)
          .map((claim) => claim.text)
          .join(' '),
      }));
    const rank = this.options.rank ?? rankByWords;
    return rank(pages, query)
      .slice(0, limit)
      .map(({ thing, score }) => ({ page: thing.page, score }));
  }

  /** The pages most relevant to a query, rendered for the model with provenance. */
  async recall(query: string, limit = 5): Promise<string> {
    const hits = await this.search(query, limit);
    if (hits.length === 0) return 'No wiki pages match.';
    return hits.map((hit) => renderPageForModel(hit.page)).join('\n\n');
  }

  /** The change log, newest first: what was filed, corrected, linked and forgotten, never forgotten text. */
  async log(limit = 200): Promise<readonly IWikiLogEntry[]> {
    return this.store.readLog(limit);
  }

  /** Every page title and kind: what the model reads first, as an index. */
  async index(): Promise<string> {
    const pages = await this.list();
    if (pages.length === 0) return 'The wiki is empty.';
    return pages
      .map(
        (page) =>
          `- ${oneLine(page.title)} [${page.id}] (${page.kind}, ${page.claims.filter(isCurrent).length} current claims)`,
      )
      .join('\n');
  }

  /**
   * Forget a claim by id, several claims by id, every claim on a page, or every current or retired
   * claim containing `text`. Returns how many claims were removed. A page left with no claims is
   * deleted, and with it every link to it and every log entry that named it.
   */
  async forget(target: TForgetTarget): Promise<number> {
    return (await this.forgetWithReport(target)).forgotten;
  }

  /**
   * Forget as `forget` does, then hand what was removed (every statement, current or retired, with
   * its conversation, and the titles of deleted pages) to the host's reach once the pages and the log
   * no longer hold it. A reach that fails is reported and never undoes the forget; one that takes long
   * holds up no other write.
   */
  async forgetWithReport(target: TForgetTarget): Promise<IForgetResult> {
    const { texts, claims } = await this.inTurn(async () => {
      const gone = forgotten(await this.store.listPages(), target, this.now().toISOString());
      if (gone.change !== undefined) await this.carryOut(gone.change);
      return gone;
    });
    const { reach } = this.options;
    if (claims === 0 || reach === undefined) return { forgotten: claims };
    try {
      return { forgotten: claims, conversations: await reach.reach(texts) };
    } catch {
      return { forgotten: claims, reachFailed: true };
    }
  }

  /** Link two existing pages, named by id or title; a link is always a page id, never free text. */
  async link(fromPage: string, toPage: string): Promise<void> {
    await this.inTurn(async () => {
      const named = { from: pageIdFor(fromPage), to: pageIdFor(toPage) };
      const change = linked(
        await this.store.getPage(named.from),
        await this.store.getPage(named.to),
        named,
        this.now().toISOString(),
      );
      if (change !== undefined) await this.carryOut(change);
    });
  }

  /**
   * Check the wiki. By default the check is logged, as the agent's own maintenance; a person merely
   * looking at the findings passes `record: false`, so looking never changes the wiki.
   */
  async lint(options: { readonly record?: boolean } = {}): Promise<ILintReport> {
    const report = checked(
      await this.store.listPages(),
      this.now().getTime(),
      this.options.staleAfterMs ?? DEFAULT_STALE_MS,
    );
    if (options.record !== false) {
      const { contradictions, stale, orphans, missingLinks } = report;
      await this.inTurn(async () =>
        this.store.appendLog({
          at: this.now().toISOString(),
          action: 'lint',
          summary: `${contradictions.length} contradiction(s), ${stale.length} stale, ${orphans.length} orphan(s), ${missingLinks.length} missing link(s)`,
        }),
      );
    }
    return report;
  }
}
