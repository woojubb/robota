/**
 * An agent's answer is plain text from a model. This reads it into paragraphs, simple lists, https
 * links and the `**emphasis**` models write out of habit, as data, so the page can only ever show text:
 * any other markup in an answer stays visible characters.
 */
type TPlain = string | { href: string };
export type TInline = TPlain | { strong: TPlain[] };
export type TBlock =
  | { kind: 'paragraph'; lines: TInline[][] }
  | { kind: 'list'; ordered: boolean; start: number; items: TInline[][] };

/** Address characters only, so a Korean particle written right after an address is not part of it. */
const ADDRESS = /https:\/\/[A-Za-z0-9][A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]*/gu;
/** Both marks on one line, around text that has no marks of its own. */
const EMPHASIS = /\*\*(?!\s)([^*\n]+)(?<!\s)\*\*/gu;
const BULLET = /^\s{0,3}[-*•]\s+(?=\S)/u;
const NUMBER = /^\s{0,3}(\d{1,3})[.)]\s+(?=\S)/u;

function trimAddress(address: string): string {
  let end = address.length;
  for (;;) {
    const last = address[end - 1] ?? '';
    const body = address.slice(0, end);
    const unopened = last === ')' && body.split(')').length > body.split('(').length;
    if (!/[.,;:!?'\]*_]/u.test(last) && !unopened) return body;
    end -= 1;
  }
}

function isAddress(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

function readLinks(text: string): TPlain[] {
  const parts: TPlain[] = [];
  let from = 0;
  for (const match of text.matchAll(ADDRESS)) {
    const href = trimAddress(match[0]);
    if (!isAddress(href)) continue;
    if (match.index > from) parts.push(text.slice(from, match.index));
    parts.push({ href });
    from = match.index + href.length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

export function readInline(text: string): TInline[] {
  const parts: TInline[] = [];
  let from = 0;
  for (const match of text.matchAll(EMPHASIS)) {
    parts.push(...readLinks(text.slice(from, match.index)), { strong: readLinks(match[1] ?? '') });
    from = match.index + match[0].length;
  }
  parts.push(...readLinks(text.slice(from)));
  return parts;
}

export function readBlocks(text: string): TBlock[] {
  const blocks: TBlock[] = [];
  let open: TBlock | undefined;
  for (const line of text.replace(/\r\n?/gu, '\n').split('\n')) {
    if (line.trim() === '') {
      // A blank line between two items does not end a list; before anything else it ends the block.
      if (open?.kind === 'paragraph') open = undefined;
      continue;
    }
    const number = NUMBER.exec(line);
    const marker = number ?? BULLET.exec(line);
    if (marker) {
      const ordered = number !== null;
      if (open?.kind !== 'list' || open.ordered !== ordered) {
        open = { kind: 'list', ordered, start: ordered ? Number(number[1]) : 1, items: [] };
        blocks.push(open);
      }
      open.items.push(readInline(line.slice(marker[0].length).trim()));
      continue;
    }
    if (open?.kind !== 'paragraph') {
      open = { kind: 'paragraph', lines: [] };
      blocks.push(open);
    }
    open.lines.push(readInline(line.trim()));
  }
  return blocks;
}
