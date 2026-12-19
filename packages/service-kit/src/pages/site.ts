/**
 * Makes the public pages of a service complete HTML, so that they read before any script runs: the service
 * draws the content, and here it gets its head, its language and its place in the html the bundler made.
 */
import { escapeHtml } from '../text.js';
import { staticFile, staticPath } from './addresses.js';

/** The size link previews show a picture in. */
const PICTURE = { width: 1200, height: 630 };

/** What search engines and link previews are told of a page. */
export interface IPageHead {
  title: string;
  description: string;
  siteName: string;
  /** The title in a link preview, when it is another one. */
  sharedTitle?: string;
  picture?: { file: string; alt: string };
}

const meta = (kind: 'name' | 'property', name: string, content: string | number) =>
  `<meta ${kind}="${name}" content="${escapeHtml(String(content))}"/>`;

/** `origin` is where the service lives, which search engines and link previews need in full. */
export function pageHead(
  at: { origin: string; page: string; locale: string; locales: readonly string[] },
  said: IPageHead,
): string {
  const { origin, page, locale, locales } = at;
  const address = (name?: string) => escapeHtml(origin + staticPath(page, name));
  const { language, region } = new Intl.Locale(locale).maximize();
  const { picture } = said;
  return [
    `<title>${escapeHtml(said.title)}</title>`,
    meta('name', 'description', said.description),
    `<link rel="canonical" href="${address(locale)}"/>`,
    ...locales.map((name) => `<link rel="alternate" hrefLang="${name}" href="${address(name)}"/>`),
    `<link rel="alternate" hrefLang="x-default" href="${address()}"/>`,
    meta('property', 'og:type', 'website'),
    meta('property', 'og:site_name', said.siteName),
    meta('property', 'og:locale', `${language}_${region}`),
    meta('property', 'og:url', origin + staticPath(page, locale)),
    meta('property', 'og:title', said.sharedTitle ?? said.title),
    meta('property', 'og:description', said.description),
    ...(picture
      ? [
          meta('property', 'og:image', `${origin}/${picture.file}`),
          meta('property', 'og:image:width', PICTURE.width),
          meta('property', 'og:image:height', PICTURE.height),
          meta('property', 'og:image:alt', picture.alt),
        ]
      : []),
    meta('name', 'twitter:card', picture ? 'summary_large_image' : 'summary'),
  ].join('');
}

function replaceOnce(html: string, part: string, by: string): string {
  const pieces = html.split(part);
  if (pieces.length !== 2) throw new Error(`The page's HTML must have exactly one ${part}`);
  return pieces.join(by);
}

/** What speaks for the parts that need a script: a built page reads without one. */
const NOTICES = /<noscript[^>]*>.*?<\/noscript\s*>/gsu;
const SCRIPTS = /\s*<(?:script\b[^>]*>\s*<\/script|link rel="modulepreload"[^>]*)>/gu;

export interface IDrawnPage {
  head: string;
  body: string;
}

/** The html the bundler made, which knows the names of the built files, with one page in it. */
export function fillShell(
  shell: string,
  page: IDrawnPage & { locale: string; headMarker: string; scripts: boolean },
): string {
  const base = shell.replace(NOTICES, '');
  let html = page.scripts ? base : base.replace(SCRIPTS, '');
  html = replaceOnce(html, '<html lang="en">', `<html lang="${page.locale}">`);
  html = replaceOnce(html, page.headMarker, page.head);
  return replaceOnce(html, '<div id="root"></div>', `<div id="root">${page.body}</div>`);
}

export function sitemap(
  origin: string,
  pages: readonly string[],
  locales: readonly string[],
): string {
  const link = (page: string, locale?: string) =>
    `<xhtml:link rel="alternate" hreflang="${locale ?? 'x-default'}" href="${origin}${staticPath(page, locale)}"/>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...pages.flatMap((page) => {
      const links = [...locales, undefined].map((locale) => link(page, locale)).join('');
      return locales.map(
        (locale) => `<url><loc>${origin}${staticPath(page, locale)}</loc>${links}</url>`,
      );
    }),
    '</urlset>',
    '',
  ].join('\n');
}

const robots = (origin: string, closed: readonly string[]) =>
  [
    'User-agent: *',
    ...closed.map((path) => `Disallow: ${path}`),
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ].join('\n');

export interface ISite<TPage extends string, TLocale extends string> {
  origin: string;
  shell: string;
  /** What stands in the shell where the head of a page goes. */
  headMarker: string;
  locales: readonly TLocale[];
  pages: readonly TPage[];
  /** Built like the others and named in no sitemap, such as the answer to an unknown address. */
  unlisted?: readonly TPage[];
  draw(page: TPage, locale: TLocale): IDrawnPage;
  /** Whether a page has something for a script to do; every one, when left out. */
  scripts?: (page: TPage) => boolean;
  /** Makes a `robots.txt` that asks search engines to leave these paths alone. */
  closed?: readonly string[];
}

/** Every file of the public pages. */
export function siteFiles<TPage extends string, TLocale extends string>(
  site: ISite<TPage, TLocale>,
): { fileName: string; source: string }[] {
  const { origin, shell, headMarker, locales, pages, unlisted = [], closed } = site;
  return [
    ...[...pages, ...unlisted].flatMap((page) =>
      locales.map((locale) => ({
        fileName: staticFile(page, locale),
        source: fillShell(shell, {
          ...site.draw(page, locale),
          locale,
          headMarker,
          scripts: site.scripts?.(page) ?? true,
        }),
      })),
    ),
    { fileName: 'sitemap.xml', source: sitemap(origin, pages, locales) },
    ...(closed ? [{ fileName: 'robots.txt', source: robots(origin, closed) }] : []),
  ];
}
