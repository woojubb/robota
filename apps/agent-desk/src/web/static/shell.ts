import type { TLocale } from '../../shared/contract';
import type { IRenderedPage } from './render';

function replaceOnce(html: string, part: string, by: string): string {
  const pieces = part ? html.split(part) : [];
  if (pieces.length !== 2) throw new Error(`index.html must have exactly one ${part}`);
  return pieces.join(by);
}

/** The built shell with a page's language, head and content in it. */
export function fillShell(shell: string, locale: TLocale, page: IRenderedPage): string {
  let html = replaceOnce(shell, '<html lang="en">', `<html lang="${locale}">`);
  html = replaceOnce(html, '<title>Robota Front Desk</title>', page.head);
  html = replaceOnce(html, '<div id="root"></div>', `<div id="root">${page.body}</div>`);
  // It speaks for the parts that need a script; these pages read without one.
  const [notice = ''] = /<noscript[^>]*>.*?<\/noscript\s*>/su.exec(html) ?? [];
  return replaceOnce(html, notice, '');
}
