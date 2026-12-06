/** Small DOM helpers: every value reaches the page as text or a property, never as markup. */
export type Child = Node | string | false | null | undefined;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: className, ...rest } = props;
  Object.assign(node, rest);
  if (className) node.className = className;
  for (const child of children) if (child) node.append(child);
  return node;
}

export function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

export const link = (href: string, text: string, className?: string): HTMLAnchorElement =>
  el('a', { href, ...(className ? { class: className } : {}) }, text);

export const field = (
  label: string,
  input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
): HTMLLabelElement => el('label', { class: 'field' }, el('span', {}, label), input);

export function copyable(text: string): HTMLElement {
  const code = el('pre', { class: 'code' }, text);
  const button = el('button', { type: 'button', class: 'secondary small' }, 'Copy');
  button.onclick = () => {
    void navigator.clipboard?.writeText(text).then(() => {
      button.textContent = 'Copied';
      setTimeout(() => (button.textContent = 'Copy'), 1500);
    });
  };
  return el('div', { class: 'copyable' }, code, button);
}

export const formatDate = (iso: string): string => new Date(iso).toLocaleString();
