/** Small DOM helpers: every value reaches the page as text or a property, never as markup. */
import { dateTime } from './format.js';

export type Child = Node | string | false | null | undefined;

interface IExtras {
  class?: string;
  data?: Record<string, string>;
  attrs?: Record<string, string>;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Omit<HTMLElementTagNameMap[K], 'children'>> & IExtras = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: className, data, attrs, ...rest } = props as IExtras;
  Object.assign(node, rest);
  Object.assign(node.dataset, data);
  for (const [name, value] of Object.entries(attrs ?? {})) node.setAttribute(name, value);
  if (className) node.className = className;
  if (tag === 'button' || (tag === 'a' && node.classList.contains('button'))) {
    styleAction(node);
  } else if (
    tag === 'textarea' ||
    tag === 'select' ||
    (tag === 'input' && node.getAttribute('type') !== 'checkbox')
  ) {
    node.classList.add('pd-input');
  }
  for (const child of children) if (child) node.append(child);
  return node;
}

/** Native controls use the same action variants as the React workspaces. */
function styleAction(node: HTMLElement): void {
  const classes = node.classList;
  classes.add('pd-action');
  const quiet = classes.contains('copy') || classes.contains('language');
  if (quiet) node.dataset.pdVariant = 'quiet';
  else if (classes.contains('danger')) node.dataset.pdVariant = 'danger';
  else if (!classes.contains('secondary')) node.dataset.pdVariant = 'primary';
  if (quiet || classes.contains('small')) node.dataset.pdSize = 'small';
}

export function svg(
  tag: string,
  attributes: Record<string, string | number>,
  ...children: (Node | string)[]
): SVGElement {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  node.append(...children);
  return node;
}

export function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

export const link = (href: string, text: string, className?: string): HTMLAnchorElement =>
  el('a', { href, ...(className ? { class: className } : {}) }, text);

/** Another site, which learns nothing about this page. */
export const external = (href: string, text: string, className = 'text-link'): HTMLAnchorElement =>
  el('a', { href, target: '_blank', rel: 'noopener noreferrer', class: className }, text);

export const field = (label: string, input: HTMLElement, help?: string): HTMLLabelElement =>
  el(
    'label',
    { class: 'pd-field' },
    el('span', {}, label),
    input,
    help ? el('small', { class: 'muted' }, help) : null,
  );

export const check = (input: HTMLInputElement, text: string): HTMLLabelElement =>
  el('label', { class: 'check' }, input, el('span', {}, text));

/** A password with a way to see it, so one field is enough. */
export function passwordField(
  label: string,
  autocomplete: 'current-password' | 'new-password',
  help?: string,
): { node: HTMLElement; input: HTMLInputElement } {
  const input = el('input', {
    type: 'password',
    name: autocomplete,
    autocomplete,
    required: true,
    maxLength: 256,
    ...(autocomplete === 'new-password' ? { minLength: 8 } : {}),
  });
  const show = el('button', { type: 'button', class: 'secondary' }, 'Show');
  show.setAttribute('aria-label', 'Show the password');
  show.onclick = () => {
    const hidden = input.type === 'password';
    input.type = hidden ? 'text' : 'password';
    show.textContent = hidden ? 'Hide' : 'Show';
    show.setAttribute('aria-label', hidden ? 'Hide the password' : 'Show the password');
    input.focus();
  };
  const id = `password-${autocomplete}`;
  input.id = id;
  return {
    input,
    node: el(
      'div',
      { class: 'pd-field' },
      el('label', { htmlFor: id }, label),
      el('div', { class: 'joined' }, input, show),
      help ? el('small', { class: 'muted' }, help) : null,
    ),
  };
}

/** A table whose cells know their column, so a narrow screen can show each row as labelled lines. */
export function table(
  heads: string[],
  rows: Child[][],
  label: string,
  /** On a narrow screen the cells speak for themselves and flow in a line, without their labels. */
  compact = false,
): HTMLElement {
  return el(
    'table',
    { attrs: { 'aria-label': label }, ...(compact ? { class: 'compact' } : {}) },
    el(
      'thead',
      {},
      el('tr', {}, ...heads.map((head) => el('th', { attrs: { scope: 'col' } }, head))),
    ),
    el(
      'tbody',
      {},
      ...rows.map((cells) =>
        el(
          'tr',
          {},
          ...cells.map((cell, index) => el('td', { data: { label: heads[index] ?? '' } }, cell)),
        ),
      ),
    ),
  );
}

export const facts = (entries: [string, Child][]): HTMLElement =>
  el(
    'dl',
    { class: 'facts' },
    ...entries.flatMap(([name, value]) => [el('dt', {}, name), el('dd', {}, value)]),
  );

export async function copyText(button: HTMLButtonElement, text: string): Promise<void> {
  const label = button.dataset.label ?? button.textContent ?? 'Copy';
  button.dataset.label = label;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    // No clipboard outside a secure context: say so instead of pretending.
    button.textContent = 'Select and copy';
  }
  setTimeout(() => (button.textContent = label), 1_500);
}

export const copyButton = (text: string, label = 'Copy'): HTMLButtonElement => {
  const button = el('button', { type: 'button', class: 'copy' }, label);
  button.onclick = () => void copyText(button, text);
  return button;
};

/** An instant as the reader's clock shows it; the exact one is in its tooltip. */
export const instant = (iso: string): HTMLElement =>
  el('time', { dateTime: iso, title: iso }, dateTime(iso));

/**
 * Repeats `work` while `node` is on the page and the page is seen. `work` says how long to pause before
 * the next round, or false to stop. The first round comes after a pause, when the node has been placed.
 */
export function poll(node: Node, pauseMs: number, work: () => Promise<number | false>): void {
  const next = (pause: number) =>
    setTimeout(() => {
      if (!node.isConnected) return;
      if (document.hidden) {
        next(pause);
        return;
      }
      work().then(
        (again) => again !== false && next(again),
        // A failed round is only a missed one; the next may work.
        () => next(Math.max(pause, 5_000)),
      );
    }, pause);
  next(pauseMs);
}
