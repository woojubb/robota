/** The library's routes: what the page may ask of the person's knowledge and what it is told. */
import { answers, get, post, takes } from '../base/contract/route.js';

export type TClaimOrigin = 'owner' | 'agent' | 'web' | 'mail' | 'peer' | 'tool';

export interface IClaimView {
  readonly id: string;
  readonly text: string;
  readonly source: {
    readonly origin: TClaimOrigin;
    readonly reference?: string;
    readonly sessionId?: string;
    readonly at: string;
  };
  readonly validFrom: string;
  readonly validTo?: string;
  readonly supersededBy?: string;
}

export interface IPageView {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly claims: readonly IClaimView[];
  readonly links: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface IPageSummary {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly currentClaims: number;
  readonly updatedAt: string;
}

export interface ILogEntry {
  readonly at: string;
  readonly action: string;
  readonly pageId?: string;
  readonly summary: string;
}

export interface ILintReport {
  readonly contradictions: readonly {
    readonly pageId: string;
    readonly claimIds: readonly string[];
  }[];
  readonly stale: readonly { readonly pageId: string; readonly claimId: string }[];
  readonly orphans: readonly string[];
  readonly missingLinks: readonly { readonly from: string; readonly to: string }[];
}

export interface ISearchResult {
  readonly page: IPageSummary;
  readonly matches: readonly string[];
}

/** What the person looks for: the words, already trimmed. */
export interface ISearchQuery {
  readonly q: string;
}

export interface INewPage {
  readonly title: string;
  readonly kind: string;
  readonly text: string;
}

export interface INewClaim {
  readonly text: string;
  readonly supersedes?: string;
}

/** What to forget: exactly one of a statement or a whole page. */
export type TForgetTarget = { readonly claimId: string } | { readonly pageId: string };

/** What a forget removed, and how far it reached into the copies the library does not own. */
export interface IForgetAnswer {
  readonly removed: number;
  /** What the saved conversations were cleaned of. */
  readonly conversations?: {
    readonly cleaned: number;
    readonly pending: number;
    readonly notReached: number;
    readonly sources: readonly string[];
    readonly notSearched?: number;
  };
  readonly reachFailed?: true;
  /** What a forget does not reach, in words. */
  readonly stays?: readonly string[];
}

export const KNOWLEDGE_ROUTES = {
  pages: get('wiki/pages', answers<{ readonly pages: readonly IPageSummary[] }>()),
  file: post('wiki/pages', answers<{ readonly pageId: string }>(), takes<INewPage>()),
  page: get('wiki/pages/:pageId', answers<{ readonly page: IPageView }>()),
  addClaim: post(
    'wiki/pages/:pageId/claims',
    answers<{ readonly claimId: string }>(),
    takes<INewClaim>(),
  ),
  forget: post('wiki/forget', answers<IForgetAnswer>(), takes<TForgetTarget>(), {
    needsAgent: true,
  }),
  log: get('wiki/log', answers<{ readonly entries: readonly ILogEntry[] }>()),
  lint: get('wiki/lint', answers<ILintReport>()),
  search: get(
    'search',
    answers<{ readonly results: readonly ISearchResult[] }>(),
    takes<ISearchQuery>(),
  ),
};
