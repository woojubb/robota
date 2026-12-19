/**
 * Importing a page as knowledge. The address is checked before every request, redirects included, and
 * the fetch is bounded in time, redirects and bytes; nothing of the page reaches the owner but its title
 * and readable text.
 */
import { LIMITS } from '../shared/contract';
import { extractHtml, extractPlain } from './extract';
import { codePoints, cut, oneLine } from './text';

export const MAX_REDIRECTS = 3;
export const IMPORT_TIMEOUT_MS = 10_000;
export const MAX_BYTES = 1_000_000;
export const MIN_TEXT_CHARS = 80;
const TYPES = ['text/html', 'text/plain', 'text/markdown'];

/** The address when it may be fetched, `undefined` otherwise. */
export function admitUrl(raw: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.username !== '' || url.password !== '') return undefined;
  if (url.port !== '') return undefined;
  const host = url.hostname.toLowerCase().replace(/\.$/u, '');
  if (host === '' || host.startsWith('[') || host.includes(':')) return undefined;
  if (/^[\d.]+$/u.test(host) || /^0x[\da-f]+$/iu.test(host)) return undefined;
  if (host === 'localhost' || !host.includes('.')) return undefined;
  if (
    ['.localhost', '.internal', '.local', '.localdomain', '.home.arpa'].some((tail) =>
      host.endsWith(tail),
    )
  )
    return undefined;
  return url;
}

export interface IImported {
  title: string;
  text: string;
  sourceUrl: string;
  /** The page was longer than an entry may be: its end is missing. */
  cut: boolean;
}

export class ImportFailed extends Error {}

type TFetch = (input: string, init?: RequestInit) => Promise<Response>;

async function readCapped(
  response: Response,
  limit: number,
): Promise<{ bytes: Uint8Array; more: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { bytes: new Uint8Array(), more: false };
  const chunks: Uint8Array[] = [];
  let size = 0;
  // One chunk past the limit tells that the page goes on.
  while (size <= limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  void reader.cancel().catch(() => undefined);
  const out = new Uint8Array(Math.min(size, limit));
  let at = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, out.length - at);
    out.set(part, at);
    at += part.length;
    if (at >= out.length) break;
  }
  return { bytes: out, more: size > limit };
}

function decode(bytes: Uint8Array, contentType: string): string {
  const label = /charset=["']?([\w-]+)/iu.exec(contentType)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

export async function importPage(
  rawUrl: string,
  doFetch: TFetch,
  userAgent: string,
): Promise<IImported> {
  const first = admitUrl(rawUrl);
  if (!first) throw new ImportFailed('address not allowed');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IMPORT_TIMEOUT_MS);
  try {
    let url = first;
    for (let hop = 0; ; hop += 1) {
      const response = await doFetch(url.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { accept: 'text/html,text/plain,text/markdown;q=0.9', 'user-agent': userAgent },
      });
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel().catch(() => undefined);
        const location = response.headers.get('location');
        if (!location || hop >= MAX_REDIRECTS) throw new ImportFailed('too many redirects');
        let next: URL | undefined;
        try {
          next = admitUrl(new URL(location, url).toString());
        } catch {
          next = undefined;
        }
        if (!next) throw new ImportFailed('redirect not allowed');
        url = next;
        continue;
      }
      if (response.status !== 200) throw new ImportFailed('page not available');
      const contentType = response.headers.get('content-type') ?? '';
      const type = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
      if (!TYPES.includes(type)) throw new ImportFailed('not a text page');
      const read = await readCapped(response, MAX_BYTES);
      const source = decode(read.bytes, contentType);
      const extracted =
        type === 'text/html'
          ? extractHtml(source, LIMITS.knowledgeChars)
          : extractPlain(source, type === 'text/markdown');
      const text = cut(extracted.text, LIMITS.knowledgeChars);
      const longer =
        read.more ||
        extracted.truncated === true ||
        codePoints(extracted.text) > LIMITS.knowledgeChars;
      if (codePoints(text) < MIN_TEXT_CHARS) throw new ImportFailed('too little text');
      const title =
        cut(oneLine(extracted.title), LIMITS.knowledgeTitleChars) ||
        cut(url.hostname + (url.pathname === '/' ? '' : url.pathname), LIMITS.knowledgeTitleChars);
      return { title, text, sourceUrl: cut(url.toString(), 2_000), cut: longer };
    }
  } catch (error) {
    if (error instanceof ImportFailed) throw error;
    throw new ImportFailed('fetch failed');
  } finally {
    clearTimeout(timer);
  }
}
