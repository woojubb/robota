/**
 * The pages the Worker answers itself instead of leaving to the static files: which path is which page,
 * the headers every page carries, and the agent's name in the head of its chat page.
 */
import { cut, escapeHtml, oneLine } from '@robota-sdk/service-kit';

import { LOCALES, type TLocale } from '../shared/contract';
import { fillEmbedOrigins } from '../shared/embed-script';
import { STATIC_PAGES, staticFile, type TStaticPage } from '../shared/static-pages';
import { SLUG_PATTERN } from './sign-in';

export const AGENT_HEAD_MARKER = '<!--agent-head-->';
export const GUIDE_MARKER = '<!--desk-guide-->';

export type TPageRoute =
  /** A public page, complete in itself; without a language the reader's browser decides. */
  | { kind: 'static'; page: TStaticPage; locale?: TLocale }
  /** The owner's side, which the script draws. */
  | { kind: 'app' }
  | { kind: 'agent'; slug: string; embed: boolean }
  /** No such page; the site says so itself. */
  | { kind: 'missing' };

const asLocale = (value: string | null | undefined) => LOCALES.find((locale) => locale === value);

/** `undefined` for a path that is not a page (an API path or a built file). */
export function routePage(url: URL): TPageRoute | undefined {
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/u, '') : url.pathname;
  if (path === '/api' || path.startsWith('/api/')) return undefined;
  if (path === '/app' || path.startsWith('/app/')) return { kind: 'app' };
  const named = path.slice(1);
  const language = asLocale(named);
  const page =
    path === '/' || language
      ? 'landing'
      : STATIC_PAGES.find((name) => name !== 'landing' && name === named);
  if (page) {
    // What the address asks for wins, in the order the page itself follows.
    const locale = asLocale(url.searchParams.get('lang')) ?? language;
    return { kind: 'static', page, ...(locale ? { locale } : {}) };
  }
  const agent = /^\/a\/([^/]*)$/u.exec(path);
  if (agent)
    return { kind: 'agent', slug: agent[1] ?? '', embed: url.searchParams.get('embed') === '1' };
  // A page's file is not an address of its own: it would lack the headers and repeat the page.
  return /\.(?!html$)[a-z\d]+$/iu.test(path) ? undefined : { kind: 'missing' };
}

/** The language a browser prefers among ours; English when it names none of them. */
export function preferredLocale(acceptLanguage: string | null): TLocale {
  let best: { locale: TLocale; weight: number } = { locale: 'en', weight: 0 };
  for (const entry of (acceptLanguage ?? '').split(',')) {
    const [tag = '', ...parameters] = entry.split(';').map((part) => part.trim());
    const locale = asLocale(tag.split('-')[0]?.toLowerCase());
    const quality = parameters.find((parameter) => /^q=/iu.test(parameter))?.slice(2);
    const weight = quality === undefined ? 1 : Number(quality);
    if (locale && weight > best.weight) best = { locale, weight };
  }
  return best.locale;
}

export function isSlug(value: string): boolean {
  return SLUG_PATTERN.test(value);
}

/** What a page may load: its own files only, no inline script. */
export function contentSecurityPolicy(embeddable: boolean): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    `frame-ancestors ${embeddable ? 'https:' : "'none'"}`,
  ].join('; ');
}

export function pageHeaders(route: TPageRoute): Headers {
  const embed = route.kind === 'agent' && route.embed;
  const headers = new Headers({
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': contentSecurityPolicy(embed),
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-content-type-options': 'nosniff',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    'cache-control': 'no-cache',
  });
  if (!embed) headers.set('x-frame-options', 'DENY');
  if (route.kind === 'agent') headers.set('x-robots-tag', 'noindex');
  return headers;
}

export interface IPublicHead {
  name: string;
  greeting: string;
}

/** The marker replaced by the agent's name in the title and the link preview, escaped. */
export function injectHead(html: string, agent: IPublicHead | undefined): string {
  if (!html.includes(AGENT_HEAD_MARKER)) return html;
  if (!agent) return html.replace(AGENT_HEAD_MARKER, '');
  const name = escapeHtml(cut(oneLine(agent.name), 80));
  const greeting = escapeHtml(cut(oneLine(agent.greeting), 200));
  const head = [
    `<title>${name}</title>`,
    `<meta property="og:title" content="${name}">`,
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="Robota Front Desk">',
    `<meta property="og:description" content="${greeting}">`,
    `<meta name="description" content="${greeting}">`,
  ].join('');
  return html.replace(AGENT_HEAD_MARKER, () => head);
}

/** The well-formed `locale:slug` pairs of the variable, in order; anything else is ignored. */
export function parseGuides(value: string | undefined): string[] {
  return (value ?? '')
    .split(/\s+/u)
    .filter((part) => /^(en|ko):[a-hj-km-np-z2-9]{10}$/u.test(part));
}

/** The marker replaced by the meta tag naming the guide agents, or by nothing. */
export function injectGuide(html: string, guides: readonly string[]): string {
  const tag = guides.length > 0 ? `<meta name="desk-guide" content="${guides.join(' ')}">` : '';
  return html.replace(GUIDE_MARKER, () => tag);
}

/**
 * Leads whoever opens a page at the service's former address to the same page at its own. For now only and
 * not to be remembered, because the former address goes to another service. The frame of an embedded button
 * stays (`undefined`): the website around it may allow frames from the former address alone.
 */
export function leadFromFormerAddress(
  route: TPageRoute,
  url: URL,
  publicUrl: string,
): Response | undefined {
  if (route.kind === 'agent' && route.embed) return undefined;
  return new Response(null, {
    status: 302,
    headers: {
      location: `${publicUrl}${url.pathname}${url.search}`,
      'cache-control': 'no-store',
    },
  });
}

export interface IAssets {
  fetch(request: Request): Promise<Response>;
}

/** The built embed script, with the address it is answered at and the service's own. */
export async function serveEmbedScript(
  request: Request,
  assets: IAssets,
  publicUrl: string,
): Promise<Response> {
  const asset = await assets.fetch(request);
  if (!asset.ok) return asset;
  const { status, headers } = asset;
  const { origin } = new URL(request.url);
  return new Response(fillEmbedOrigins(await asset.text(), [origin, publicUrl]), {
    status,
    headers,
  });
}

/** The page for a route, from the file the web build made for it. */
export async function servePage(
  route: TPageRoute,
  request: Request,
  assets: IAssets,
  lookup: (slug: string) => Promise<IPublicHead | undefined>,
  guides: readonly string[] = [],
): Promise<Response> {
  const headers = pageHeaders(route);
  let file = 'index.html';
  if (route.kind === 'agent') file = 'chat.html';
  if (route.kind === 'static') {
    const locale = route.locale ?? preferredLocale(request.headers.get('accept-language'));
    file = staticFile(route.page, locale);
    headers.set('content-language', locale);
    if (!route.locale) headers.set('vary', 'accept-language');
  }
  const asset = await assets.fetch(new Request(new URL(`/${file}`, request.url).toString()));
  if (!asset.ok)
    return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
  let body = injectGuide(await asset.text(), guides);
  let status = route.kind === 'missing' ? 404 : 200;
  if (route.kind === 'agent') {
    const agent = isSlug(route.slug) ? await lookup(route.slug) : undefined;
    if (!agent) status = 404;
    body = injectHead(body, agent);
  }
  return new Response(body, { status, headers });
}
