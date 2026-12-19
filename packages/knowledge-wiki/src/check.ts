/** What is wrong with a wiki: contradictions, stale claims, orphan pages and unlinked mentions. */
import { wordsOf } from './rank.js';
import { isCurrent } from './rules.js';

import type { IClaim, IWikiPage, TPageKind } from './types.js';

export interface ILintReport {
  /** Pages holding more than one current claim marked as superseding the same earlier claim, or the same text twice. */
  readonly contradictions: readonly { pageId: string; claimIds: readonly string[] }[];
  /** Current claims older than the stale bound on pages of time-sensitive kinds. */
  readonly stale: readonly { pageId: string; claimId: string }[];
  /** Pages nothing links to (persona pages excepted). */
  readonly orphans: readonly string[];
  /** A page whose claims mention another page's title without linking to it. */
  readonly missingLinks: readonly { from: string; to: string }[];
}

const TIME_SENSITIVE: ReadonlySet<TPageKind> = new Set(['matter', 'preference', 'place']);

/** The ids of claims on one page that cannot both hold, as far as their words show it. */
function contradicting(current: readonly IClaim[]): string[][] {
  const found: string[][] = [];
  const byText = new Map<string, string[]>();
  for (const claim of current) {
    const key = claim.text.trim().toLowerCase();
    byText.set(key, [...(byText.get(key) ?? []), claim.id]);
  }
  for (const ids of byText.values()) if (ids.length > 1) found.push(ids);
  const negations = current.filter((claim) =>
    /\b(no longer|not|never|stopped|doesn't|does not)\b/iu.test(claim.text),
  );
  for (const negation of negations) {
    const negated = wordsOf(negation.text);
    const conflict = current.find((claim) => {
      if (negations.includes(claim)) return false;
      const words = wordsOf(claim.text);
      return words.filter((word) => negated.includes(word)).length >= Math.min(2, words.length);
    });
    if (conflict !== undefined) found.push([conflict.id, negation.id]);
  }
  return found;
}

export function checked(
  pages: readonly IWikiPage[],
  now: number,
  staleAfterMs: number,
): ILintReport {
  const contradictions: { pageId: string; claimIds: string[] }[] = [];
  const stale: { pageId: string; claimId: string }[] = [];
  const missingLinks: { from: string; to: string }[] = [];
  for (const page of pages) {
    const current = page.claims.filter(isCurrent);
    for (const claimIds of contradicting(current))
      contradictions.push({ pageId: page.id, claimIds });
    if (TIME_SENSITIVE.has(page.kind))
      for (const claim of current)
        if (now - Date.parse(claim.validFrom) > staleAfterMs)
          stale.push({ pageId: page.id, claimId: claim.id });
    const text = current.map((claim) => claim.text.toLowerCase()).join(' ');
    for (const other of pages) {
      if (other.id === page.id || page.links.includes(other.id)) continue;
      if (other.title.length > 2 && text.includes(other.title.toLowerCase()))
        missingLinks.push({ from: page.id, to: other.id });
    }
  }
  const linkedTo = new Set(pages.flatMap((page) => page.links));
  const orphans =
    pages.length > 1
      ? pages.filter(({ id, kind }) => kind !== 'persona' && !linkedTo.has(id)).map(({ id }) => id)
      : [];
  return { contradictions, stale, orphans, missingLinks };
}
