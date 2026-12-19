/**
 * What a model wrote is plain text with paragraphs, simple lists and links; the server takes out every
 * other mark. This reads it as data, so that the page can only ever show text.
 */
export type TInline = string | { href: string; name?: string };
export type TBlock =
  | { kind: 'paragraph'; lines: TInline[][] }
  | { kind: 'list'; ordered: boolean; start: number; items: TInline[][] };

/** A named link or an address; only address characters, so that a particle written after one is no part. */
const LINK =
  /\[([^\][\n]+)\]\((https?:\/\/[^\s()]+(?:\([^\s()]*\)[^\s()]*)*)\)|https:\/\/[A-Za-z0-9][A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]*/gu;
const BULLET = /^\s*-\s+(?=\S)/u;
const NUMBER = /^\s*(\d{1,3})\.\s+(?=\S)/u;

/** The end of a sentence is no part of the address before it. */
function trimAddress(address: string): string {
  let body = address;
  for (;;) {
    const unopened = body.endsWith(')') && body.split(')').length > body.split('(').length;
    if (!/[.,;:!?'\]*_]$/u.test(body) && !unopened) return body;
    body = body.slice(0, -1);
  }
}

/** An address that can be opened without harm: https, and nobody's name or password in it. */
export function safeAddress(value: string): URL | undefined {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  return url?.protocol === 'https:' && !url.username && !url.password ? url : undefined;
}

export const siteOf = (url: URL): string => url.hostname.replace(/^www\./u, '');

export function readInline(text: string): TInline[] {
  const parts: TInline[] = [];
  let from = 0;
  for (const match of text.matchAll(LINK)) {
    const [whole, name, named] = match;
    const href = named ?? trimAddress(whole);
    if (match.index > from) parts.push(text.slice(from, match.index));
    if (safeAddress(href)) parts.push(name ? { href, name } : { href });
    // An address that is no link is still told: the name alone would promise one.
    else parts.push(name ? `${name} (${href})` : href);
    from = match.index + (named ? whole.length : href.length);
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

export function readBlocks(text: string): TBlock[] {
  const blocks: TBlock[] = [];
  let open: TBlock | undefined;
  const begin = <T extends TBlock>(block: T): T => {
    blocks.push(block);
    open = block;
    return block;
  };
  for (const line of text.split(/\r\n?|\n/u)) {
    if (line.trim() === '') {
      // Models leave blank lines between the items of one list.
      if (open?.kind === 'paragraph') open = undefined;
      continue;
    }
    const number = NUMBER.exec(line);
    const marker = number ?? BULLET.exec(line);
    if (!marker) {
      const paragraph =
        open?.kind === 'paragraph' ? open : begin({ kind: 'paragraph' as const, lines: [] });
      paragraph.lines.push(readInline(line.trim()));
      continue;
    }
    const ordered = number !== null;
    const list =
      open?.kind === 'list' && open.ordered === ordered
        ? open
        : begin({
            kind: 'list' as const,
            ordered,
            start: number ? Number(number[1]) : 1,
            items: [],
          });
    list.items.push(readInline(line.slice(marker[0].length).trim()));
  }
  return blocks;
}
