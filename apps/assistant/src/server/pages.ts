/** The pages: which built file answers an address, in which language, and the headers all of them carry. */
import { LOCALES, type TLocale } from '../shared/contract';
import { PUBLIC_PAGES, staticFile, type TStaticPage } from '../shared/static-pages';
import type { IEnv } from './env';

/** A page loads its own files and nothing else; scripts and styles inside the HTML do not run. */
const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

interface IPage {
  page: TStaticPage | 'app';
  /** What the address itself asks for. */
  locale?: TLocale;
}

const asLocale = (value: string | null | undefined) => LOCALES.find((locale) => locale === value);

function pageAt(url: URL): IPage {
  const path = url.pathname.replace(/(?<=.)\/+$/u, '');
  if (path === '/app' || path.startsWith('/app/')) return { page: 'app' };
  const named = path.slice(1);
  const inPath = asLocale(named);
  const locale = asLocale(url.searchParams.get('lang')) ?? inPath;
  const page =
    path === '/' || inPath
      ? 'landing'
      : PUBLIC_PAGES.find((name) => name !== 'landing' && name === named);
  return { page: page ?? 'missing', ...(locale ? { locale } : {}) };
}

/**
 * The language a browser prefers among ours. One that names other languages only gets English, one that
 * names none at all gets Korean, the first language of the service.
 */
function preferredLocale(acceptLanguage: string | null): TLocale {
  const wanted = (acceptLanguage ?? '')
    .split(',')
    .map((entry) => {
      const [tag = '', ...parameters] = entry.split(';').map((part) => part.trim().toLowerCase());
      const weight = parameters.find((parameter) => parameter.startsWith('q='))?.slice(2);
      return { tag, weight: weight === undefined ? 1 : Number(weight) };
    })
    .filter(({ tag }) => tag !== '' && tag !== '*');
  if (wanted.length === 0) return 'ko';
  const ours = wanted
    .map(({ tag, weight }) => ({ locale: asLocale(tag.split('-')[0]), weight }))
    .filter(({ locale, weight }) => locale && weight > 0)
    .sort((one, other) => other.weight - one.weight);
  return ours[0]?.locale ?? 'en';
}

const plain = (text: string, status: number, headers: Record<string, string> = {}) =>
  new Response(text, {
    status,
    headers: { 'content-type': 'text/plain', 'cache-control': 'no-store', ...headers },
  });

/** The answer to every address that is not `/api/*` and not one of the built files. */
export async function servePage(
  request: Request,
  env: Pick<IEnv, 'ASSETS'>,
  url: URL,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD')
    return plain('Pages can only be read.', 405, { allow: 'GET, HEAD' });
  const { page, locale: asked } = pageAt(url);
  const headers = new Headers({
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': POLICY,
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-cache',
  });
  let file = 'index.html';
  if (page !== 'app') {
    const locale = asked ?? preferredLocale(request.headers.get('accept-language'));
    file = staticFile(page, locale);
    headers.set('content-language', locale);
    if (!asked) headers.set('vary', 'accept-language');
  }
  const asset = await env.ASSETS.fetch(new Request(new URL(`/${file}`, url)));
  if (!asset.ok) return plain('This page is away for a moment. Please try again.', 503);
  return new Response(request.method === 'HEAD' ? null : asset.body, {
    status: page === 'missing' ? 404 : 200,
    headers,
  });
}
