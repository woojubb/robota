/**
 * The pages the Worker answers itself instead of leaving to the static files: which path is which page,
 * the headers every page carries, and the agent's name in the head of its chat page.
 */
import {
  builtPage,
  contentPolicy,
  cut,
  escapeHtml,
  languageOf,
  oneLine,
  pageHeaders as headersOf,
  staticFile,
  staticPageAt,
  type IAssets,
} from '@robota-sdk/service-kit';

import { LOCALES, type TLocale } from '../shared/contract';
import { fillEmbedOrigins } from '../shared/embed-script';
import { STATIC_PAGES, type TStaticPage } from '../shared/static-pages';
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

/** `undefined` for a path that is not a page (an API path or a built file). */
export function routePage(url: URL): TPageRoute | undefined {
  const { path, page, locale } = staticPageAt(url, { pages: STATIC_PAGES, locales: LOCALES });
  if (path === '/api' || path.startsWith('/api/')) return undefined;
  if (path === '/app' || path.startsWith('/app/')) return { kind: 'app' };
  if (page) return { kind: 'static', page, ...(locale ? { locale } : {}) };
  const agent = /^\/a\/([^/]*)$/u.exec(path);
  if (agent)
    return { kind: 'agent', slug: agent[1] ?? '', embed: url.searchParams.get('embed') === '1' };
  // A page's file is not an address of its own: it would lack the headers and repeat the page.
  return /\.(?!html$)[a-z\d]+$/iu.test(path) ? undefined : { kind: 'missing' };
}

export function isSlug(value: string): boolean {
  return SLUG_PATTERN.test(value);
}

export function pageHeaders(route: TPageRoute): Headers {
  const embed = route.kind === 'agent' && route.embed;
  return headersOf({
    'content-security-policy': contentPolicy(embed ? { framedBy: 'https:' } : {}),
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    ...(embed ? {} : { 'x-frame-options': 'DENY' }),
    ...(route.kind === 'agent' ? { 'x-robots-tag': 'noindex' } : {}),
  });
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

/** The former address leads to the public one, except an embedded frame may still be restricted to it. */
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

/** The built embed script names its answering address and the public address it may lead to. */
export async function serveEmbedScript(
  request: Request,
  assets: IAssets,
  publicUrl: string,
): Promise<Response> {
  const asset = await assets.fetch(request);
  if (!asset.ok) return asset;
  const { status, headers } = asset;
  return new Response(
    fillEmbedOrigins(await asset.text(), [new URL(request.url).origin, publicUrl]),
    {
      status,
      headers,
    },
  );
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
  let file = route.kind === 'agent' ? 'chat.html' : 'index.html';
  if (route.kind === 'static') {
    const language = languageOf(request, route.locale, { locales: LOCALES, other: 'en' });
    file = staticFile(route.page, language.locale);
    for (const [name, value] of Object.entries(language.headers)) headers.set(name, value);
  }
  const agent = route.kind === 'agent' && isSlug(route.slug) ? await lookup(route.slug) : undefined;
  const found = route.kind === 'agent' ? agent !== undefined : route.kind !== 'missing';
  const page = await builtPage(assets, new URL(request.url), {
    file,
    headers,
    status: found ? 200 : 404,
    fill: (html) => injectHead(injectGuide(html, guides), agent),
  });
  return (
    page ?? new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } })
  );
}
