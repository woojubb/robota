/**
 * The library's routes. What a person types here is the person's own word: a fact added or corrected
 * from the page is filed with origin `owner`.
 */
import { badRequest, record, text } from '../base/kernel/fields.js';
import { RefusedError } from '../base/kernel/refused.js';
import { PAGE_KINDS } from '@robota-sdk/knowledge-wiki';

import type { THandlers } from '../base/contract/route.js';
import type { KNOWLEDGE_ROUTES, IPageSummary } from './contract.js';
import type { IWikiPage, TPageKind } from '@robota-sdk/knowledge-wiki';
import type { KnowledgeWiki } from './wiki.js';

export interface IKnowledgeRoutesOptions {
  readonly wiki: KnowledgeWiki;
  /** What a forget does not reach, in words; the conversations that clean their copies state it. */
  readonly stays: readonly string[];
}

function summary(page: IWikiPage): IPageSummary {
  return {
    id: page.id,
    title: page.title,
    kind: page.kind,
    currentClaims: page.claims.filter((claim) => claim.validTo === undefined).length,
    updatedAt: page.updatedAt,
  };
}

export function createKnowledgeRoutes({
  wiki,
  stays,
}: IKnowledgeRoutesOptions): THandlers<typeof KNOWLEDGE_ROUTES> {
  return {
    pages: { run: async () => ({ pages: (await wiki.list()).map(summary) }) },
    file: {
      input(raw) {
        const body = record(raw);
        const kind = text(body, 'kind');
        if (!PAGE_KINDS.includes(kind as TPageKind))
          throw badRequest(`kind must be one of ${PAGE_KINDS.join(', ')}`);
        return { kind, title: text(body, 'title'), text: text(body, 'text') };
      },
      async run({ input }) {
        const filed = await wiki.remember({
          pageTitle: input.title,
          kind: input.kind as TPageKind,
          claim: input.text,
          source: { origin: 'owner' },
        });
        return { pageId: filed.pageId };
      },
    },
    page: {
      async run({ params }) {
        const page = await wiki.read(params.pageId);
        if (page === undefined) throw new RefusedError('no such page', 404);
        return { page };
      },
    },
    addClaim: {
      async input(raw, params) {
        if ((await wiki.read(params.pageId)) === undefined)
          throw new RefusedError('no such page', 404);
        const body = record(raw);
        const supersedes = text(body, 'supersedes', true);
        return { text: text(body, 'text'), ...(supersedes !== undefined && { supersedes }) };
      },
      async run({ params, input }) {
        const page = await wiki.read(params.pageId);
        if (page === undefined) throw new RefusedError('no such page', 404);
        const filed = await wiki.remember({
          pageTitle: page.title,
          claim: input.text,
          source: { origin: 'owner' },
          ...(input.supersedes !== undefined && { supersedes: input.supersedes }),
        });
        return { claimId: filed.claimId };
      },
    },
    forget: {
      input(raw) {
        const body = record(raw);
        const claimId = text(body, 'claimId', true);
        const pageId = text(body, 'pageId', true);
        if ((claimId === undefined) === (pageId === undefined))
          throw badRequest('give exactly one of claimId and pageId');
        return claimId !== undefined ? { claimId } : { pageId: pageId! };
      },
      async run({ input }) {
        const result = await wiki.forgetWithReport(input);
        // Nothing was removed, so there was nothing to look for in the conversations.
        if (result.forgotten === 0) return { removed: 0 };
        return {
          removed: result.forgotten,
          // What the saved conversations were cleaned of, and the chats the statement was learned in.
          ...(result.conversations !== undefined && { conversations: result.conversations }),
          ...(result.reachFailed === true && { reachFailed: true as const }),
          stays,
        };
      },
    },
    log: { run: async () => ({ entries: await wiki.log() }) },
    lint: { run: async () => wiki.lint({ record: false }) },
    search: {
      input: (raw) => ({ q: ((raw as URLSearchParams).get('q') ?? '').trim() }),
      async run({ input }) {
        if (input.q === '') return { results: [] };
        const words = input.q.toLowerCase().split(/\s+/u);
        const hits = await wiki.search(input.q, 20);
        return {
          results: hits.map((hit) => ({
            page: summary(hit.page),
            matches: hit.page.claims
              .filter(
                (claim) =>
                  claim.validTo === undefined &&
                  words.some((word) => claim.text.toLowerCase().includes(word)),
              )
              .map((claim) => claim.text),
          })),
        };
      },
    },
  };
}
