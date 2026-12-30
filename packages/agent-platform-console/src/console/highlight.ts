/**
 * A tiny tokenizer for the few languages the guides use. It colours what helps reading (comments,
 * strings, keywords, names of JSON fields) and never loses a character: the pieces join to the source.
 */
import type { TLanguage } from './description.js';

export type TTokenKind = 'comment' | 'string' | 'keyword' | 'number' | 'name';
export interface IToken {
  text: string;
  kind?: TTokenKind;
}

const STRING = String.raw`"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'`;
const NUMBER = String.raw`\b\d[\d_]*(?:\.\d+)?\b`;
const words = (text: string): string => String.raw`\b(?:${text.split(' ').join('|')})\b`;

const RULES: Record<TLanguage, [TTokenKind, string][]> = {
  json: [
    ['name', String.raw`"(?:\\.|[^"\\])*"(?=\s*:)`],
    ['string', String.raw`"(?:\\.|[^"\\])*"`],
    ['keyword', words('true false null')],
    ['number', String.raw`-?${NUMBER}`],
  ],
  javascript: [
    ['comment', String.raw`\/\/[^\n]*|\/\*[\s\S]*?\*\/`],
    ['string', String.raw`${STRING}|${'`'}(?:\\[\s\S]|[^${'`'}\\])*${'`'}`],
    [
      'keyword',
      words(
        'async await catch const else export false for from function if import in let new null of return throw true try typeof undefined while',
      ),
    ],
    ['number', NUMBER],
  ],
  python: [
    ['comment', String.raw`#[^\n]*`],
    ['string', `"""[\\s\\S]*?"""|${STRING}`],
    [
      'keyword',
      words(
        'and as async await def elif else except False for from if import in is lambda None not or raise return True try while with',
      ),
    ],
    ['number', NUMBER],
  ],
  bash: [
    ['string', STRING],
    ['name', String.raw`\$\w+`],
    ['keyword', String.raw`(?<=^|\n|[|;]\s*)(?:curl|export|node|python3)\b`],
  ],
};

export function tokenize(source: string, language: TLanguage): IToken[] {
  const rules = RULES[language];
  const pattern = new RegExp(rules.map(([, rule]) => `(${rule})`).join('|'), 'g');
  const tokens: IToken[] = [];
  let at = 0;
  for (const match of source.matchAll(pattern)) {
    if (match.index > at) tokens.push({ text: source.slice(at, match.index) });
    const rule = rules[match.slice(1).findIndex((group) => group !== undefined)];
    tokens.push({ text: match[0], ...(rule ? { kind: rule[0] } : {}) });
    at = match.index + match[0].length;
  }
  if (at < source.length) tokens.push({ text: source.slice(at) });
  return tokens;
}
