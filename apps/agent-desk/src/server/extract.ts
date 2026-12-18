/**
 * The readable text of a page, by a small tokenizer that behaves the same in every runtime. It drops the
 * parts that are not content, keeps headings and list items on their own lines, decodes entities and
 * collapses whitespace.
 */

export interface IExtracted {
  title: string;
  text: string;
}

const DROP = new Set([
  'script',
  'style',
  'noscript',
  'nav',
  'footer',
  'header',
  'aside',
  'svg',
  'form',
  'template',
]);
const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
]);
const BLOCK = new Set([
  'p',
  'div',
  'section',
  'article',
  'main',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'table',
  'tr',
  'blockquote',
  'pre',
  'figure',
  'figcaption',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'br',
  'hr',
  'details',
  'summary',
  'body',
]);
const RAW_TEXT = new Set(['script', 'style']);

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  hellip: '\u2026',
  mdash: '\u2014',
  ndash: '\u2013',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  bull: '\u2022',
  middot: '\u00b7',
  laquo: '\u00ab',
  raquo: '\u00bb',
  euro: '\u20ac',
};

export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/giu, (whole, body: string) => {
    if (body.startsWith('#')) {
      const code =
        body[1]?.toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (
        !Number.isFinite(code) ||
        code <= 0 ||
        code > 0x10ffff ||
        (code >= 0xd800 && code < 0xe000)
      )
        return ' ';
      return String.fromCodePoint(code);
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

/** Reads a tag starting at `<`; attribute values may hold `>`. Returns the end index, or -1. */
function tagEnd(html: string, start: number): number {
  let quote = '';
  for (let index = start + 1; index < html.length; index += 1) {
    const char = html[index];
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '>') return index;
  }
  return -1;
}

function tidy(lines: string[]): string {
  const out: string[] = [];
  for (const line of lines) {
    const clean = line.replace(/[\p{Cc}\s]+/gu, ' ').trim();
    if (clean !== '') out.push(clean);
  }
  return out.join('\n');
}

export function extractHtml(html: string): IExtracted {
  const lines: string[] = [];
  let line = '';
  const flush = () => {
    lines.push(line);
    line = '';
  };
  let title = '';
  let inTitle = false;
  let headings = '';
  let inH1 = false;
  let skip = '';
  let depth = 0;
  // ASCII-only, so every index in it is an index in the page.
  const lower = html.replace(/[A-Z]/gu, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf('<', index);
    const stop = open === -1 ? html.length : open;
    if (stop > index) {
      const chunk = html.slice(index, stop);
      if (inTitle) title += chunk;
      else if (skip === '') {
        const decoded = decodeEntities(chunk);
        line += decoded;
        if (inH1) headings += decoded;
      }
    }
    if (open === -1) break;
    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4);
      index = end === -1 ? html.length : end + 3;
      continue;
    }
    const end = tagEnd(html, open);
    if (end === -1) break;
    const match = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)/u.exec(html.slice(open, end + 1));
    index = end + 1;
    if (!match) continue;
    const closing = match[1] === '/';
    const name = (match[2] ?? '').toLowerCase();
    // The document's own title is the first; a drawing inside the page may carry one of its own.
    if (name === 'title' && skip === '') {
      inTitle = !closing && title === '';
      continue;
    }
    if (!closing && RAW_TEXT.has(name)) {
      const close = lower.indexOf(`</${name}`, index);
      const after = close === -1 ? -1 : html.indexOf('>', close);
      index = after === -1 ? html.length : after + 1;
      continue;
    }
    if (skip !== '') {
      if (name === skip && !VOID.has(name)) {
        depth += closing ? -1 : html[end - 1] === '/' ? 0 : 1;
        if (depth <= 0) skip = '';
      }
      continue;
    }
    if (!closing && DROP.has(name) && !VOID.has(name) && html[end - 1] !== '/') {
      skip = name;
      depth = 1;
      flush();
      continue;
    }
    if (name === 'h1') inH1 = !closing;
    if (BLOCK.has(name)) flush();
    if (!closing && name === 'li') line = '- ';
  }
  flush();
  const text = tidy(lines.map((entry) => entry.replace(/^- $/u, '')));
  return { title: tidy([decodeEntities(title)]) || tidy([headings.split('\n')[0] ?? '']), text };
}

/** Plain text and Markdown are already text; Markdown's first heading is its title. */
export function extractPlain(source: string, markdown: boolean): IExtracted {
  const lines = source.replace(/\r\n?/gu, '\n').split('\n');
  const cleaned = lines.map((line) =>
    line
      .replace(/[^\P{Cc}\t]/gu, ' ')
      .replace(/[ \t]+/gu, ' ')
      .trim(),
  );
  let title = '';
  if (markdown)
    title =
      /^#{1,6}\s+(.+)$/u.exec(cleaned.find((line) => /^#{1,6}\s+\S/u.test(line)) ?? '')?.[1] ?? '';
  return { title, text: cleaned.filter((line) => line !== '').join('\n') };
}
