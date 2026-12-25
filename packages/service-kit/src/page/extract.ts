/**
 * The readable text of a page, by a small tokenizer that behaves the same in every runtime. It drops the
 * parts that are not content, keeps headings and list items on their own lines, decodes entities and
 * collapses whitespace.
 */

const DROP = new Set([
  'script',
  'style',
  'noscript',
  'nav',
  'svg',
  'template',
  // The fields of a form; its text and its buttons (a question may be one) stay.
  'select',
  'textarea',
  'datalist',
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
  'header',
  'footer',
  'aside',
]);
const RAW_TEXT = new Set(['script', 'style']);
/** Tags that style a word without setting it apart: a letter on each side is one word. */
const RUN_ON = new Set([
  'b',
  'i',
  'em',
  'strong',
  'u',
  'mark',
  'code',
  'abbr',
  'cite',
  'q',
  'kbd',
  'var',
  'samp',
  'time',
  'font',
  'big',
  'tt',
]);

export interface IExtracted {
  title: string;
  text: string;
  /** Reading stopped because the page held more than the limit asked for. */
  truncated?: boolean;
}

interface ICell {
  text: string;
  header: boolean;
  colspan: number;
  rowspan: number;
}
interface IRow {
  cells: ICell[];
  /** How many of its cells were written out above a table inside one of them. */
  emitted?: number;
  /** In a `thead`. */
  inHead: boolean;
}
interface ITable {
  rows: IRow[];
  row: IRow | undefined;
  cell: ICell | undefined;
  caption: string;
  inCaption: boolean;
  inHead: boolean;
}

/** A heading is repeated in front of values only in a table small enough for that to help. */
const MAX_HEADED_ROWS = 60;
const HEADING_CHARS = 60;
const MAX_SPAN = 200;
/** How far past the limit reading goes on. */
const READ_SLACK = 4_096;

const isHeaderRow = (row: IRow): boolean =>
  row.cells.length > 0 && (row.inHead || row.cells.every((cell) => cell.header));

/**
 * The work one page may cost: every loop charges what it looks at, lays out or copies, and reading stops
 * with the text marked as truncated when it is used up, so no page can take more than a bounded time or
 * make a text without end: a merged cell is written once for every place it covers.
 */
export const PAGE_WORK = 4_000_000;
/** The work a page may still cost. It goes below zero by at most the step that used it up. */
export interface IPageBudget {
  left: number;
}
/** What of a tag is looked at: its attributes beyond this are not read. */
const TAG_CHARS = 2_000;
/** How deep tables may stand in tables. */
const MAX_NESTING = 12;

/** The cells laid on a grid; a merged cell fills every place it covers. Undefined when the budget is spent. */
function layout(rows: IRow[], budget: IPageBudget): (ICell | undefined)[][] | undefined {
  const grid: (ICell | undefined)[][] = rows.map(() => []);
  for (let r = 0; r < rows.length; r += 1) {
    let c = 0;
    for (const cell of rows[r]?.cells ?? []) {
      while (grid[r]?.[c] !== undefined) c += 1;
      budget.left -= cell.colspan * cell.rowspan + 1;
      if (budget.left < 0) return undefined;
      for (let dr = 0; dr < cell.rowspan; dr += 1)
        for (let dc = 0; dc < cell.colspan; dc += 1) {
          const target = grid[r + dr];
          if (target) target[c + dc] = cell;
        }
      c += cell.colspan;
    }
  }
  // A cell that reaches down from the end of a wide row makes the rows below it as wide.
  for (const line of grid) {
    budget.left -= line.length + 1;
    if (budget.left < 0) return undefined;
  }
  return grid;
}

/**
 * A table as lines, written from a grid so that a merged cell stands in every place it covers and
 * nothing after it moves. The heading words go in front of the values only when the table has exactly
 * one heading row, it is the first, it is plain, and no later row is a heading or a single remark;
 * otherwise there are no heading words, because wrong ones state false facts. The lines end where the
 * budget does, because a merged cell is written once for every place.
 */
function tableLines(table: ITable, budget: IPageBudget): string[] {
  const out: string[] = [];
  const caption = table.caption.trim();
  if (caption !== '') out.push(caption);
  const rows = table.rows;
  const grid = layout(rows, budget);
  if (!grid) {
    for (const row of rows) {
      const line = row.cells.map((cell) => cell.text).join(' | ');
      if (line.replace(/[\s|]/gu, '') !== '') out.push(line);
    }
    return out;
  }
  const columns = grid.reduce((most, line) => Math.max(most, line.length), 0);
  /** One line of so many places, or undefined when the budget does not cover it. */
  const written = (places: number, textAt: (place: number) => string): string | undefined => {
    const cells: string[] = [];
    for (let place = 0; place < places; place += 1) {
      const text = textAt(place);
      budget.left -= text.length + 1;
      if (budget.left < 0) return undefined;
      cells.push(text);
    }
    while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
    return cells.join(' | ');
  };
  const plain = (r: number): string | undefined => {
    const cells = rows[r]?.cells ?? [];
    // One cell across the whole width is a remark, said once.
    if (cells.length === 1 && columns > 1 && (cells[0]?.colspan ?? 1) >= columns)
      return cells[0]?.text ?? '';
    // Only as far as the row goes: a wide row elsewhere does not widen every other row.
    return written(grid[r]?.length ?? 0, (c) => grid[r]?.[c]?.text ?? '');
  };
  const filled = (row: IRow) => row.cells.filter((cell) => cell.text !== '').length;
  const headed =
    rows.length > 0 &&
    rows.length <= MAX_HEADED_ROWS + 1 &&
    isHeaderRow(rows[0] as IRow) &&
    rows.filter(isHeaderRow).length === 1 &&
    rows.every(
      (row, r) =>
        row.cells.length === columns &&
        row.cells.every((cell) => cell.colspan === 1 && cell.rowspan === 1) &&
        (r === 0 || columns < 2 || filled(row) > 1),
    );
  if (!headed) {
    for (let r = 0; r < rows.length; r += 1) {
      const line = plain(r);
      if (line === undefined) return out;
      if (line !== '') out.push(line);
    }
    return out;
  }
  const words = (rows[0]?.cells ?? []).map((cell) =>
    [...cell.text].slice(0, HEADING_CHARS).join(''),
  );
  for (let r = 0; r < rows.length; r += 1) {
    const cells = rows[r]?.cells ?? [];
    const line =
      r === 0
        ? plain(0)
        : written(cells.length, (at) => {
            const cell = cells[at];
            const text = cell?.text ?? '';
            // A heading cell that starts a row names the row.
            if (at === 0 && cell?.header) return text;
            const word = words[at];
            return word && text ? `${word}: ${text}` : text;
          });
    if (line === undefined) return out;
    out.push(line);
  }
  return out;
}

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
  // The last character that is not a space: a quote opens a value only straight after `=`.
  let last = '';
  for (let index = start + 1; index < html.length; index += 1) {
    const char = html[index] ?? '';
    if (quote) {
      if (char === quote) quote = '';
    } else if ((char === '"' || char === "'") && last === '=') quote = char;
    else if (char === '>') return index;
    if (!quote && !/\s/u.test(char)) last = char;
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

/** The line being written, kept in the pieces it came in: adding to it never copies what stands before. */
class Line {
  #pieces: string[] = [];

  add(text: string): void {
    if (text !== '') this.#pieces.push(text);
  }
  /** Its last characters, at most so many. */
  tail(characters: number): string {
    let tail = '';
    for (let at = this.#pieces.length - 1; at >= 0 && tail.length < characters; at -= 1)
      tail = `${(this.#pieces[at] ?? '').slice(tail.length - characters)}${tail}`;
    return tail;
  }
  /** The place of what is added next. */
  get end(): number {
    return this.#pieces.length;
  }
  /** Takes out what was added from a place on. */
  takeFrom(place: number): string {
    return this.#pieces.splice(place).join('');
  }
}

const STRIKE = new Set(['s', 'del', 'strike']);

/** Whether the start of a tag (in lower case, bounded) crosses its element out by style. */
function isCrossedOut(head: string): boolean {
  const style = head.indexOf('style');
  if (style < 0) return false;
  const through = head.indexOf('line-through', style);
  if (through < 0) return false;
  const decoration = head.indexOf('text-decoration', style);
  return decoration >= 0 && decoration < through && !/[>]/u.test(head.slice(decoration, through));
}

/** The budget may be the caller's own, which then holds what reading the page has cost. */
export function extractHtml(
  html: string,
  limit = Number.POSITIVE_INFINITY,
  budget: IPageBudget = { left: PAGE_WORK },
): IExtracted {
  const lines: string[] = [];
  const line = new Line();
  // What has been read, so reading stops once the limit is passed.
  let size = 0;
  let truncated = false;
  // Crossed-out text. Inline, it is dropped when a price follows it and otherwise kept as what it was
  // before. Over blocks, rows or cells (`<del><p>`, a row crossed out by its style) the text stays where
  // it is, marked as what it was before, so a cell is not lost and an old notice is not read as current.
  let struck = '';
  let pendingStrike = '';
  let frame: { name: string; depth: number; wrapping: boolean } | undefined;
  let wrapFrom = -1;
  const target = lines;
  // Whether a tag stood between the text before and the text now.
  let boundary = false;
  const settleStrike = (followed: string) => {
    if (pendingStrike === '') return;
    const before = pendingStrike;
    pendingStrike = '';
    if (/^\s*[\p{Sc}\d]/u.test(followed)) return;
    // What is written in its place counts towards the limit.
    size += before.length + 14;
    line.add(`${/\S$/u.test(line.tail(1)) ? ' ' : ''}(before: ${before}) `);
  };
  /** Marks the crossed-out text of the line as what it was before. */
  const wrapCrossed = () => {
    if (wrapFrom < 0) return;
    const crossed = line.takeFrom(wrapFrom);
    budget.left -= crossed.length;
    const part = tidy([crossed]);
    if (part !== '') line.add(`(before: ${part})`);
    size += part.length + 10;
    wrapFrom = -1;
  };
  const endFrame = () => {
    if (!frame) return;
    if (frame.wrapping) wrapCrossed();
    else pendingStrike = tidy([struck]);
    frame = undefined;
    struck = '';
  };
  const flush = () => {
    wrapCrossed();
    settleStrike('');
    target.push(line.takeFrom(0));
  };
  const tables: ITable[] = [];
  const current = () => tables[tables.length - 1];
  // Whether a gap in the markup may need a space where the text on both sides is not already apart.
  let gap = false;
  const closeCell = () => {
    const table = current();
    if (!table || !table.cell) return;
    wrapCrossed();
    settleStrike('');
    const text = line.takeFrom(0);
    budget.left -= text.length + 1;
    table.cell.text = tidy([text]);
    table.row?.cells.push(table.cell);
    table.cell = undefined;
  };
  const closeRow = () => {
    const table = current();
    if (!table) return;
    closeCell();
    if (table.row && table.row.cells.length > 0) table.rows.push(table.row);
    table.row = undefined;
  };
  const closeTable = () => {
    const table = current();
    if (!table) return;
    closeRow();
    tables.pop();
    for (const entry of tableLines(table, budget)) target.push(entry);
    line.takeFrom(0);
  };
  const append = (decoded: string) => {
    const table = current();
    if (frame && !frame.wrapping) {
      // Crossed-out text counts towards the limit too, and only its start is kept.
      size += decoded.length;
      if (struck.length < 2_000) struck += decoded;
      return;
    }
    if (table && table.inCaption) {
      table.caption += decoded;
      return;
    }
    if (table && !table.cell) return;
    size += decoded.length;
    settleStrike(decoded);
    // Text after a gap in the markup is set apart from text before it, unless it is punctuation, a
    // decimal or thousands mark beside a digit, or the sign of an address.
    // Cents and thousands join: a point before exactly two digits, a comma before exactly three.
    const joins =
      (/\d\./u.test(line.tail(2)) && /^\d{2}(?!\d)/u.test(decoded)) ||
      (/\d,/u.test(line.tail(2)) && /^\d{3}(?!\d)/u.test(decoded));
    const digits = boundary && /\d/u.test(line.tail(1)) && /^\d/u.test(decoded);
    if ((gap && /\S$/u.test(line.tail(1)) && /^[^\s.,;:!?)\]@]/u.test(decoded) && !joins) || digits)
      line.add(' ');
    gap = false;
    boundary = false;
    if (frame?.wrapping && wrapFrom < 0) wrapFrom = line.end;
    line.add(decoded);
  };
  let title = '';
  let inTitle = false;
  let tooDeep = 0;
  let headings = '';
  let inH1 = false;
  let skip = '';
  let depth = 0;
  // ASCII-only, so every index in it is an index in the page.
  const lower = html.replace(/[A-Z]/gu, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));
  let index = 0;
  while (index < html.length) {
    if (size > limit + READ_SLACK || budget.left <= 0) {
      truncated = true;
      break;
    }
    // A `<` is the start of a tag only before a letter, `/`, `!` or `?`: before a number it is text.
    let open = html.indexOf('<', index);
    while (open !== -1 && !/[A-Za-z/!?]/u.test(html[open + 1] ?? ''))
      open = html.indexOf('<', open + 1);
    const stop = open === -1 ? html.length : open;
    if (stop > index) {
      const chunk = html.slice(index, stop);
      budget.left -= chunk.length;
      if (inTitle) title += chunk;
      else if (skip === '') {
        const decoded = decodeEntities(chunk);
        append(decoded);
        if (inH1) headings += decoded;
      }
    }
    if (open === -1) break;
    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4);
      index = end === -1 ? html.length : end + 3;
      budget.left -= index - open;
      continue;
    }
    const end = tagEnd(html, open);
    if (end === -1) {
      // A tag that never ends: the rest of the page is not read, and the result says so.
      truncated = true;
      break;
    }
    budget.left -= end - open + 1;
    // Only the start of a tag is looked at; what follows in a very long one is not read.
    const head = html.slice(open, Math.min(end + 1, open + TAG_CHARS));
    const match = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)/u.exec(head);
    index = end + 1;
    if (!match) continue;
    boundary = true;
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
      const next = after === -1 ? html.length : after + 1;
      budget.left -= next - index;
      index = next;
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
      if (tables.length === 0) flush();
      continue;
    }
    // A picture: its words, or that there is one where a table cell holds nothing else.
    if (name === 'img' && !closing) {
      const tag = head;
      const alt = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/iu.exec(tag);
      const words = tidy([decodeEntities(alt?.[1] ?? alt?.[2] ?? '')]);
      if (words !== '') {
        gap = true;
        append(words);
        gap = true;
      } else if (current()?.cell) {
        gap = true;
        append('(picture)');
      }
      continue;
    }
    const structural =
      BLOCK.has(name) || ['tr', 'td', 'th', 'tbody', 'thead', 'tfoot', 'caption'].includes(name);
    // An element crossed out ends where it closes.
    if (frame && name === frame.name && !VOID.has(name)) {
      frame.depth += closing ? -1 : html[end - 1] === '/' ? 0 : 1;
      if (frame.depth <= 0) endFrame();
    } else if (frame && !frame.wrapping && name === 'br') {
      // A line break inside crossed-out text is a space: what follows is crossed out too.
      struck += ' ';
      continue;
    } else if (frame && structural) {
      // A block inside crossed-out text keeps the text where it stands; one that closes an unclosed
      // crossing-out ends it.
      if (closing) {
        if (!frame.wrapping) endFrame();
      } else if (!frame.wrapping) {
        if (struck.trim() === '') frame.wrapping = true;
        else endFrame();
      }
    }
    const styledOut =
      !closing &&
      !frame &&
      !STRIKE.has(name) &&
      !VOID.has(name) &&
      html[end - 1] !== '/' &&
      isCrossedOut(lower.slice(open, Math.min(end + 1, open + TAG_CHARS)));
    if ((STRIKE.has(name) && !closing && !frame) || styledOut) {
      frame = { name, depth: 1, wrapping: structural && !STRIKE.has(name) };
      struck = '';
    }
    if (STRIKE.has(name)) continue;
    if (name === 'h1') inH1 = !closing;
    if (name === 'table') {
      // Tables deeper than a page can mean are read as part of the one they stand in.
      if (closing && tooDeep > 0) {
        tooDeep -= 1;
        continue;
      }
      if (!closing && tables.length >= MAX_NESTING) {
        tooDeep += 1;
        continue;
      }
      if (closing) {
        closeTable();
      } else {
        // A table inside a cell is read as a table of its own: what stands above it (the row's earlier
        // cells and the text so far) is written out first, so a name is not torn from its table.
        const outer = current();
        if (outer?.cell) {
          wrapCrossed();
          settleStrike('');
          for (const row of outer.rows) {
            const text = row.cells.map((cell) => cell.text).join(' | ');
            if (text.replace(/[\s|]/gu, '') !== '') target.push(text);
          }
          outer.rows = [];
          const cells = outer.row?.cells ?? [];
          // Only the cells not yet written out: earlier ones went above an earlier table.
          const fresh = cells.slice(outer.row?.emitted ?? 0);
          const begun = line.takeFrom(0);
          budget.left -= fresh.length + begun.length + 1;
          const above = [...fresh.map((cell) => cell.text), tidy([begun])]
            .filter((text) => text !== '')
            .join(' | ');
          if (above !== '') target.push(above);
          for (const cell of fresh) cell.text = '';
          if (outer.row) outer.row.emitted = cells.length;
        }
        if (tables.length === 0) flush();
        tables.push({
          rows: [],
          row: undefined,
          cell: undefined,
          caption: '',
          inCaption: false,
          inHead: false,
        });
        line.takeFrom(0);
      }
      gap = true;
      continue;
    }
    const table = current();
    if (table) {
      if (name === 'caption') {
        table.inCaption = !closing;
        continue;
      }
      if (name === 'thead') {
        closeRow();
        table.inHead = !closing;
        continue;
      }
      if (name === 'tbody' || name === 'tfoot') {
        closeRow();
        table.inHead = false;
        continue;
      }
      if (name === 'tr' || name === 'td' || name === 'th') {
        if (name === 'tr') {
          closeRow();
          if (!closing) table.row = { cells: [], inHead: table.inHead };
        } else {
          closeCell();
          if (!closing) {
            if (!table.row) table.row = { cells: [], inHead: table.inHead };
            const tag = head;
            const span = (attribute: string) =>
              Math.min(
                MAX_SPAN,
                Math.max(
                  1,
                  Number(
                    new RegExp(`${attribute}\\s*=\\s*["']?(\\d{1,3})`, 'iu').exec(tag)?.[1] ?? 1,
                  ),
                ),
              );
            table.cell = {
              text: '',
              header: name === 'th',
              colspan: span('colspan'),
              rowspan: span('rowspan'),
            };
            line.takeFrom(0);
          }
        }
        continue;
      }
    }
    if (BLOCK.has(name)) {
      if (table) gap = true;
      else flush();
    } else if (!RUN_ON.has(name)) gap = true;
    if (!closing && name === 'li' && !table) line.add('- ');
  }
  while (tables.length > 0) closeTable();
  endFrame();
  flush();
  // The last table of a page may be what used the budget up.
  if (budget.left < 0) truncated = true;
  const text = tidy(lines.map((entry) => entry.replace(/^- $/u, '')));
  return {
    title: tidy([decodeEntities(title)]) || tidy([headings.split('\n')[0] ?? '']),
    text,
    ...(truncated ? { truncated: true } : {}),
  };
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
