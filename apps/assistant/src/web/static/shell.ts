/** Puts a drawn page into the HTML the build made, which knows the names of the built files. */
import type { TLocale } from '../../shared/contract';
import type { TStaticPage } from '../../shared/static-pages';
import type { IRenderedPage } from './render';

function replaceOnce(html: string, part: string, by: string): string {
  const pieces = html.split(part);
  if (pieces.length !== 2) throw new Error(`The page's HTML must have exactly one ${part}`);
  return pieces.join(by);
}

const SCRIPTS = /\s*<(?:script\b[^>]*>\s*<\/script|link rel="modulepreload"[^>]*)>/gu;

export function fillShell(
  shell: string,
  page: TStaticPage,
  locale: TLocale,
  { head, body }: IRenderedPage,
): string {
  // Everything but the first page is only read, so it loads no script.
  const base = page === 'landing' ? shell : shell.replace(SCRIPTS, '');
  let html = replaceOnce(base, '<html lang="en">', `<html lang="${locale}">`);
  html = replaceOnce(html, '<!--head-->', head);
  return replaceOnce(html, '<div id="root"></div>', `<div id="root">${body}</div>`);
}
