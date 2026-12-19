/**
 * An answer as the page shows it: without the marks the run put into it for the app, and as plain text
 * where the model wrote markup all the same. What stays is what the page knows how to show: lines that
 * begin with "- " or "1. ", links as `[title](https://...)`, and bare addresses.
 */
import { visible } from '@robota-sdk/service-kit';

import type { IRefs } from '../person/feature';
import { withSpokenHours } from './hours';
import { ADDRESS, addressAndRest, leadsTo, type TLead } from './links';
import { wellMannered, withNameApart } from './manner';

/** One or more short names in brackets, alone or in parentheses, with the space before them. */
const MARKS =
  /[^\S\n]*(?:\(\s*\[\s*([me]\d{1,4}(?:[\s,;/]+[me]\d{1,4})*)\s*\]\s*\)|\[\s*([me]\d{1,4}(?:[\s,;/]+[me]\d{1,4})*)\s*\](?!\())/gu;
/** What the app puts before earlier messages, when the model copies that. */
const TIME = /^\s*\[\d{4}-\d{2}-\d{2}(?: [A-Z][a-z]{2})? \d{2}:\d{2}(?:, [a-z ]+)?\]\s*/u;

const LINK = /!?\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"\n]*")?\)/gu;
/** Around a number that stands for a link while the text around it is cleaned. */
const [OPEN, CLOSE] = ['\uE000', '\uE001'];
const HELD = /\uE000(\d+)\uE001/gu;

const DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/u;
const FENCE_OR_RULE = /^\s*(?:```.*|~~~.*|(?:[-*_=]\s*){3,})$/u;

function withoutMarks(text: string, refs: IRefs): { text: string; used: string[] } {
  const used = new Set<string>();
  const clean = text.replace(MARKS, (whole, inner?: string, alone?: string) => {
    const names = (inner ?? alone ?? '').match(/[me]\d+/gu) ?? [];
    const memories = names.flatMap((name) => refs.id('m', name) ?? []);
    memories.forEach((id) => used.add(id));
    // A short name of an entry is the app's only when there is such an entry.
    const isMark = names.some((name) => name.startsWith('m') || refs.id('e', name));
    return isMark ? '' : whole;
  });
  return { text: clean, used: [...used] };
}

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/gu, '')
    .split('|')
    .map((cell) => cell.replace(/<br\s*\/?>/giu, ', ').trim());
}

/** A row as a line of a list: what it is about, then each value with the name of its column. */
function row(heads: readonly string[], line: string): string {
  const [first = '', ...rest] = cells(line);
  const values = rest.flatMap((value, at) => {
    if (value === '') return [];
    const head = heads[at + 1];
    return [rest.length > 1 && head ? `${head} ${value}` : value];
  });
  return `- ${[first, values.join(', ')].filter(Boolean).join(': ')}`;
}

function withoutTables(lines: readonly string[]): string[] {
  const out: string[] = [];
  let heads: string[] | undefined;
  lines.forEach((line, at) => {
    if (heads && line.includes('|')) {
      if (!DIVIDER.test(line)) out.push(row(heads, line));
      return;
    }
    heads = undefined;
    const next = lines[at + 1] ?? '';
    if (line.includes('|') && next.includes('|') && DIVIDER.test(next)) heads = cells(line);
    else out.push(line);
  });
  return out;
}

/** A line without what would make it a heading, a quotation or another kind of list. */
function plainLine(line: string): string {
  return line
    .replace(TIME, '')
    .replace(/^\s*(?:>\s?)+/u, '')
    .replace(/^\s*#{1,6}\s+(.*?)\s*#*\s*$/u, '$1')
    .replace(/^\s*[*+\u2022\u00B7\u2013-]\s+/u, '- ')
    .trim();
}

/** Pairs of signs around words, never signs between numbers. */
function withoutEmphasis(text: string): string {
  return text
    .replace(/(?<![\w*])\*\*(?=\S)(.+?)(?<=\S)\*\*/gu, '$1')
    .replace(/(?<!\w)__(?=\S)(.+?)(?<=\S)__(?!\w)/gu, '$1')
    .replace(/(?<![\w*])\*(?=[^\s*])([^*\n]+?)(?<=\S)\*(?![\w*])/gu, '$1')
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/gu, '$1')
    .replace(/`([^`\n]+)`/gu, '$1');
}

/**
 * Cleans the words and leaves links as they are; one that leads nowhere on the web, or not where the answer
 * may lead, becomes its words.
 */
function inline(text: string, lead: TLead | undefined, name: string | undefined): string {
  const held: string[] = [];
  const hold = (link: string) => `${OPEN}${held.push(link) - 1}${CLOSE}`;
  const address = (found: string): string => {
    const [shown, rest] = addressAndRest(found, lead);
    return `${hold(shown)}${rest}`;
  };
  const placeOf = (url: string) =>
    lead ? lead(url) : /^https?:\/\//iu.test(url) ? url : undefined;
  const restored = (words: string) =>
    words.replace(HELD, (_whole, at: string) => held[Number(at)] ?? '');
  const loose = text
    .replace(/[\uE000\uE001]/gu, '')
    .replace(/<(https?:\/\/[^\s<>]+)>/giu, '$1')
    .replace(LINK, (_whole, title: string, url: string) => {
      const place = placeOf(url);
      if (!place) return title;
      return hold(`[${restored(withoutEmphasis(title).replace(ADDRESS, address))}](${place})`);
    })
    .replace(/https?:\/\/(?=\uE000)/giu, '')
    .replace(ADDRESS, address);
  // Signs that were taken out can have stood inside an address, which only now is one.
  const clean = withoutEmphasis(loose).replace(ADDRESS, address);
  return restored(withNameApart(withSpokenHours(clean), name));
}

export function readAnswer(
  text: string,
  refs: IRefs,
  known?: readonly string[],
  /** What the person is called. */
  name?: string,
): { text: string; used: string[] } {
  const spaced = visible(text)
    .replace(/\r\n?/gu, '\n')
    .replace(/[^\S\n]+/gu, ' ');
  const marked = withoutMarks(spaced, refs);
  const lines = withoutTables(marked.text.split('\n'))
    .flatMap((line) => line.split(/<br\s*\/?>/iu))
    .filter((line) => !FENCE_OR_RULE.test(line))
    .map(plainLine);
  const shown = inline(lines.join('\n'), known && leadsTo(known), name)
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
  return { text: wellMannered(shown, name), used: marked.used };
}
