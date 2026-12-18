/** Code as the page shows it: coloured through the DOM, with its title and a way to copy it. */
import { fill, type ICode, type IPassage } from './description.js';
import { copyButton, el, type Child } from './dom.js';
import { tokenize } from './highlight.js';
import { apiUrl } from './state.js';

const LANGUAGE_NAMES = {
  bash: 'Shell',
  javascript: 'JavaScript',
  python: 'Python',
  json: 'JSON',
} as const;

export const highlighted = (source: string, language: ICode['language']): HTMLElement =>
  el(
    'code',
    {},
    ...tokenize(source, language).map((token) =>
      token.kind ? el('span', { class: `t-${token.kind}` }, token.text) : token.text,
    ),
  );

/** A box of code; `tabIndex` lets a keyboard scroll a line that is too long. */
const body = (code: ICode, source: string): HTMLElement =>
  el('pre', { tabIndex: 0 }, highlighted(source, code.language));

export function codeBlock(code: ICode, key?: string): HTMLElement {
  const source = fill(code.source, apiUrl, key);
  return el(
    'figure',
    { class: 'code' },
    el(
      'figcaption',
      {},
      el('span', {}, code.title ?? LANGUAGE_NAMES[code.language]),
      copyButton(source),
    ),
    body(code, source),
  );
}

/** The program language the reader last chose, for every group of programs on the page. */
let preferred: ICode['language'] | undefined;
const groups = new Set<{ node: HTMLElement; draw: () => void }>();

/** The same program in several languages: one at a time, chosen once for the whole page. */
function programs(codes: ICode[]): HTMLElement {
  const node = el('figure', { class: 'code' });
  const draw = () => {
    const shown = codes.find((code) => code.language === preferred) ?? codes[0];
    if (!shown) return;
    const source = fill(shown.source, apiUrl);
    const choices = codes.map((code) => {
      const button = el(
        'button',
        {
          type: 'button',
          class: 'language',
          attrs: { 'aria-pressed': String(code === shown) },
        },
        LANGUAGE_NAMES[code.language],
      );
      button.onclick = () => {
        preferred = code.language;
        for (const group of groups) {
          if (group.node.isConnected) group.draw();
          else groups.delete(group);
        }
        node.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
      };
      return button;
    });
    node.replaceChildren(
      el(
        'figcaption',
        {},
        el('span', { class: 'languages' }, ...choices),
        shown.title ? el('span', { class: 'file' }, shown.title) : null,
        copyButton(source),
      ),
      body(shown, source),
    );
  };
  draw();
  groups.add({ node, draw });
  return node;
}

const isProgram = (code: ICode): boolean =>
  code.language === 'javascript' || code.language === 'python';

/** Samples in order; neighbouring JavaScript and Python ones are one program in two languages. */
export function codeBlocks(codes: ICode[], key?: string): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let at = 0; at < codes.length; at += 1) {
    const code = codes[at]!;
    const other = codes[at + 1];
    if (isProgram(code) && other && isProgram(other) && other.language !== code.language) {
      out.push(programs([code, other]));
      at += 1;
    } else out.push(codeBlock(code, key));
  }
  return out;
}

/** Text with backticks as code. */
export const inline = (text: string): Child[] =>
  text.split(/`([^`]+)`/).map((part, index) => (index % 2 === 1 ? el('code', {}, part) : part));

const paragraphs = (text: string): string[] => text.trim().split(/\n\s*\n/);

export const prose = (text: string): HTMLElement[] =>
  paragraphs(text).map((paragraph) => el('p', {}, ...inline(paragraph)));

/** Text from the deployment, shown exactly as it is. */
export const plainText = (text: string): HTMLElement[] =>
  paragraphs(text).map((paragraph) => el('p', {}, paragraph));

export const passage = ({ text, code }: IPassage): HTMLElement[] => [
  ...prose(text),
  ...codeBlocks(code),
];
