/**
 * What a model wrote is plain text with paragraphs, simple lists and links. This reads it as data, so that
 * a page can only ever show text: any other markup in it stays the characters it is.
 */
export type TPlain = string | { href: string; name?: string };
export type TInline = TPlain | { strong: TPlain[] };
export type TBlock =
  | { kind: 'paragraph'; lines: TInline[][] }
  | { kind: 'list'; ordered: boolean; start: number; items: TInline[][] };

/** What else than paragraphs, lists and bare addresses is read; the rest stays visible characters. */
export interface IMarks {
  /** `**words**` */
  bold?: boolean;
  /** `[words](address)` */
  named?: boolean;
}

/** Only address characters, so that a particle written right after an address is no part of it. */
const ADDRESS = "https://[A-Za-z0-9][A-Za-z0-9\\-._~:/?#[\\]@!$&'()*+,;=%]*";
const NAMED = '\\[([^\\][\\n]+)\\]\\((https?://[^\\s()]+(?:\\([^\\s()]*\\)[^\\s()]*)*)\\)';
const BARE_LINK = new RegExp(ADDRESS, 'gu');
const ANY_LINK = new RegExp(`${NAMED}|${ADDRESS}`, 'gu');
/** Both marks on one line, around text that has no marks of its own. */
const EMPHASIS = /\*\*(?!\s)([^*\n]+)(?<!\s)\*\*/gu;
const BULLET = /^\s*[-*\u2022]\s+(?=\S)/u;
const NUMBER = /^\s*(\d{1,3})[.)]\s+(?=\S)/u;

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

function readLinks(text: string, named: boolean): TPlain[] {
  const parts: TPlain[] = [];
  const add = (words: string) => {
    const last = parts.at(-1);
    if (typeof last === 'string') parts[parts.length - 1] = last + words;
    else if (words) parts.push(words);
  };
  let from = 0;
  for (const match of text.matchAll(named ? ANY_LINK : BARE_LINK)) {
    const [whole, name, address] = match;
    const href = address ?? trimAddress(whole);
    add(text.slice(from, match.index));
    if (safeAddress(href)) parts.push(name ? { href, name } : { href });
    // An address that is no link is still told: the name alone would promise one.
    else add(name ? `${name} (${href})` : href);
    from = match.index + (address ? whole.length : href.length);
  }
  add(text.slice(from));
  return parts;
}

export function readInline(text: string, { bold = false, named = false }: IMarks = {}): TInline[] {
  if (!bold) return readLinks(text, named);
  const parts: TInline[] = [];
  let from = 0;
  for (const match of text.matchAll(EMPHASIS)) {
    parts.push(...readLinks(text.slice(from, match.index), named));
    parts.push({ strong: readLinks(match[1] ?? '', named) });
    from = match.index + match[0].length;
  }
  parts.push(...readLinks(text.slice(from), named));
  return parts;
}

export function readBlocks(text: string, marks?: IMarks): TBlock[] {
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
      paragraph.lines.push(readInline(line.trim(), marks));
      continue;
    }
    const ordered = number !== null;
    const start = number ? Number(number[1]) : 1;
    const list =
      open?.kind === 'list' && open.ordered === ordered
        ? open
        : begin({ kind: 'list' as const, ordered, start, items: [] });
    list.items.push(readInline(line.slice(marker[0].length).trim(), marks));
  }
  return blocks;
}
