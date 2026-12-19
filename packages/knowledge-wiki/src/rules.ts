/**
 * What becomes of the pages when something is filed, linked or forgotten. Nothing here reads or writes a
 * store: each rule takes the pages it needs and answers with the change, so a wiki whose store makes it
 * wait and one whose store answers at once keep to the same rules.
 */
import { oneLine } from './render.js';

import type {
  IClaim,
  IClaimSource,
  IForgottenText,
  IWikiLogEntry,
  IWikiPage,
  TPageKind,
} from './types.js';

/** Why the wiki did not do what it was asked. */
export type TWikiRefusal = 'secret' | 'unknown-page' | 'unknown-claim';

export class WikiRefusedError extends Error {
  constructor(
    readonly kind: TWikiRefusal,
    reason: string,
  ) {
    super(reason);
    this.name = 'WikiRefusedError';
  }
}

export interface IRememberInput {
  readonly pageTitle: string;
  /** The page's id, when the host names its pages itself; otherwise the title makes it. */
  readonly pageId?: string;
  readonly kind?: TPageKind;
  readonly claim: string;
  readonly source: Omit<IClaimSource, 'at'>;
  /** A current claim on the page this one replaces; it is retired, not deleted. */
  readonly supersedes?: string;
  /** Pages to link from this page. */
  readonly linkTo?: readonly string[];
}

export interface IRememberResult {
  readonly pageId: string;
  readonly claimId: string;
  readonly retired?: string;
}

export type TForgetTarget =
  { claimId: string } | { claimIds: readonly string[] } | { pageId: string } | { text: string };

/** What a store has to do for one change, in this order. */
export interface IWikiChange {
  readonly put: readonly IWikiPage[];
  readonly drop?: readonly string[];
  /** Which entries of the log stay; absent, all of them. */
  readonly keeps?: (entry: IWikiLogEntry) => boolean;
  readonly entry: IWikiLogEntry;
}

export function pageIdFor(title: string): string {
  const slug = title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  const ascii = /^[a-z0-9-]+$/.test(slug) && slug !== '' ? slug : undefined;
  if (ascii !== undefined) return ascii;
  // A title in another script keeps a stable, filesystem-safe id.
  let hash = 0;
  for (const char of title) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0;
  return `page-${hash.toString(36)}`;
}

export const isCurrent = (claim: IClaim): boolean => claim.validTo === undefined;

/**
 * What is to be filed as it will be stored, or a refusal. Stored text is single-line, so no claim can lay
 * out a line that reads as another claim.
 */
export function readied(
  raw: IRememberInput,
  refuses: (text: string) => boolean,
): IRememberInput & { readonly pageId: string } {
  const pageTitle = oneLine(raw.pageTitle);
  const { reference } = raw.source;
  const input = {
    ...raw,
    pageTitle,
    pageId: raw.pageId ?? pageIdFor(pageTitle),
    claim: oneLine(raw.claim),
    source: { ...raw.source, ...(reference !== undefined && { reference: oneLine(reference) }) },
    ...(raw.linkTo !== undefined && { linkTo: raw.linkTo.map(oneLine) }),
  };
  const written = [input.claim, pageTitle, input.source.reference ?? '', ...(input.linkTo ?? [])];
  if (written.some(refuses))
    throw new WikiRefusedError(
      'secret',
      'This looks like a secret or an identifier and is not kept in the wiki',
    );
  return input;
}

/** Files a claim on its page, which is made when there is none. The same statement again is the same claim. */
export function filed(
  existing: IWikiPage | undefined,
  input: ReturnType<typeof readied>,
  claimId: string,
  at: string,
): { result: IRememberResult; change?: IWikiChange } {
  const { pageId, supersedes } = input;
  const before = existing?.claims ?? [];
  const retired = before.find((claim) => claim.id === supersedes && isCurrent(claim))?.id;
  if (supersedes !== undefined && retired === undefined)
    throw new WikiRefusedError('unknown-claim', `No current claim ${supersedes} on page ${pageId}`);
  const same = before.find((claim) => isCurrent(claim) && claim.text === input.claim);
  if (same !== undefined && retired === undefined) return { result: { pageId, claimId: same.id } };
  const claims = before.map((claim) =>
    claim.id === retired ? { ...claim, validTo: at, supersededBy: claimId } : claim,
  );
  const links = [...(existing?.links ?? []), ...(input.linkTo ?? []).map(pageIdFor)];
  return {
    result: { pageId, claimId, ...(retired !== undefined && { retired }) },
    change: {
      put: [
        {
          id: pageId,
          title: existing?.title ?? input.pageTitle,
          kind: existing?.kind ?? input.kind ?? 'other',
          claims: [
            ...claims,
            { id: claimId, text: input.claim, source: { ...input.source, at }, validFrom: at },
          ],
          links: [...new Set(links)].filter((link) => link !== pageId),
          createdAt: existing?.createdAt ?? at,
          updatedAt: at,
        },
      ],
      entry: {
        at,
        action: retired === undefined ? 'remember' : 'supersede',
        pageId,
        claimId,
        summary: retired === undefined ? 'claim added' : `claim ${retired} retired`,
      },
    },
  };
}

function isWanted(target: TForgetTarget): (page: IWikiPage, claim: IClaim) => boolean {
  if ('claimIds' in target) {
    const ids = new Set(target.claimIds);
    return (_page, claim) => ids.has(claim.id);
  }
  if ('claimId' in target) return (_page, claim) => claim.id === target.claimId;
  if ('pageId' in target) return (page) => page.id === target.pageId;
  const text = target.text.toLowerCase();
  return (_page, claim) => claim.text.toLowerCase().includes(text);
}

/**
 * Takes claims off every page that holds them. A page left without claims goes, and with it every link to
 * it and every log entry that named it, since a page's id is its title and can carry the fact itself.
 */
export function forgotten(
  pages: readonly IWikiPage[],
  target: TForgetTarget,
  at: string,
): { texts: readonly IForgottenText[]; claims: number; change?: IWikiChange } {
  const wanted = isWanted(target);
  const claims = new Set<string>();
  const drop = new Set<string>();
  const texts: IForgottenText[] = [];
  const left: IWikiPage[] = [];
  for (const page of pages) {
    const gone = page.claims.filter((claim) => wanted(page, claim));
    for (const { id, text, source } of gone) {
      claims.add(id);
      const { sessionId } = source;
      texts.push({ text, kind: 'claim', ...(sessionId !== undefined && { sessionId }) });
    }
    if (gone.length > 0 && gone.length === page.claims.length) {
      drop.add(page.id);
      texts.push({ text: page.title, kind: 'title' });
    } else
      left.push(
        gone.length === 0
          ? page
          : { ...page, claims: page.claims.filter((claim) => !gone.includes(claim)) },
      );
  }
  if (claims.size === 0) return { texts, claims: 0 };
  const unlinked = left.map((page) =>
    page.links.some((link) => drop.has(link))
      ? { ...page, links: page.links.filter((link) => !drop.has(link)) }
      : page,
  );
  const before = new Set(pages);
  return {
    texts: distinct(texts),
    claims: claims.size,
    change: {
      put: unlinked.filter((page) => !before.has(page)).map((page) => ({ ...page, updatedAt: at })),
      drop: [...drop],
      keeps: ({ pageId = '', linkedTo = '', claimId = '' }) =>
        !drop.has(pageId) && !drop.has(linkedTo) && !claims.has(claimId),
      entry: { at, action: 'forget', summary: `${claims.size} claim(s) forgotten` },
    },
  };
}

function distinct(texts: readonly IForgottenText[]): IForgottenText[] {
  const seen = new Set<string>();
  return texts.filter((entry) => {
    const key = JSON.stringify([entry.kind, entry.sessionId ?? null, entry.text]);
    const isNew = !seen.has(key);
    seen.add(key);
    return isNew;
  });
}

/** Links a page to another; both have to be there, so a link is always a page id and never free text. */
export function linked(
  from: IWikiPage | undefined,
  to: IWikiPage | undefined,
  named: { readonly from: string; readonly to: string },
  at: string,
): IWikiChange | undefined {
  if (from === undefined) throw new WikiRefusedError('unknown-page', `No wiki page ${named.from}`);
  if (to === undefined) throw new WikiRefusedError('unknown-page', `No wiki page ${named.to}`);
  if (from.links.includes(to.id) || from.id === to.id) return undefined;
  return {
    put: [{ ...from, links: [...from.links, to.id], updatedAt: at }],
    entry: { at, action: 'link', pageId: from.id, linkedTo: to.id, summary: 'linked' },
  };
}
