/**
 * Reads one public page for a run: over https only, with every address judged before it is asked, the
 * first one and each one a redirect leads to, and within bounds of time, size and kind. Nothing of the
 * person or the run goes along, and what the site asks of automated readers holds.
 */
import { openEgressExchange, type IEgressDeps } from '@robota-sdk/agent-core/node';
import {
  pageAddress,
  type IWebPage,
  type TPageRefusal,
  type TWebPageReader,
} from '@robota-sdk/agent-platform-robota';
import { browserAddress } from '@robota-sdk/agent-platform-robota/contract';
import { cut, extractHtml, extractPlain } from '@robota-sdk/service-kit';

import { bodyOf } from './response-body.js';
import { mayRead, rulesFor, type ISiteRule } from './robots.js';

/** For everything one page takes: redirects, the rules of its site and its text. */
const PAGE_MS = 10_000;
const PAGE_BYTES = 3_000_000;
// A rendered index can be larger than a text read. The separate renderer envelope still bounds
// the serialized document together with all of its assets.
const BROWSER_HTML_BYTES = 4_000_000;
/** A site slow to say its rules does not use up the time of the page. */
const RULES_MS = 2_000;
const RULES_BYTES = 512_000;
/** What an address is compared with is the site's to write, so its own length is bounded too. */
const MAX_ADDRESS_CHARS = 2_048;
const MAX_REDIRECTS = 3;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** How far into a page its own word for its charset is looked for. */
const CHARSET_BYTES = 4_096;

const TYPES = ['text/html', 'text/plain', 'text/markdown'];
const READER = 'RobotaPageReader';
const HEADERS = {
  'user-agent': `${READER}/1.0 (+https://robota.io)`,
  accept: TYPES.join(','),
};

export class Refused extends Error {
  constructor(readonly refusal: TPageRefusal) {
    super(refusal);
  }
}

/** Apply the same robots and pinned-address checks to text pages, browser pages and their assets. */
export function publicPages(deps: IEgressDeps) {
  /** What the sites a run reads ask for, read once: a run hands all its pages the one signal it stops by. */
  const rulesInRun = new WeakMap<AbortSignal, Map<string, Promise<ISiteRule[]>>>();
  return async function read<T>(
    url: URL,
    signal: AbortSignal,
    take: (answer: Response, at: URL) => Promise<T>,
    allow?: (target: URL) => boolean,
    accept?: string,
  ): Promise<T> {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(PAGE_MS)]);
    const rules = rulesInRun.get(signal) ?? new Map<string, Promise<ISiteRule[]>>();
    rulesInRun.set(signal, rules);
    const admit = async (target: URL) => {
      if (allow && !allow(target)) throw new Refused('not-allowed');
      const { origin } = target;
      const asked = rules.get(origin) ?? rulesOf(origin, deps, bounded, allow);
      rules.set(origin, asked);
      if (!mayRead(await asked, target)) throw new Refused('not-allowed');
    };
    return ask(url, deps, bounded, take, admit, accept);
  };
}

export function webPageReader(deps: IEgressDeps = {}): TWebPageReader {
  const read = publicPages(deps);
  return async (url, { maxChars, signal, browserWithhold }) => {
    const allow = browserWithhold
      ? (target: URL) => !!browserAddress(target.href, browserWithhold)
      : undefined;
    try {
      return await read(url, signal, (answer, at) => pageOf(answer, at, maxChars), allow);
    } catch (error) {
      signal.throwIfAborted();
      return { refused: error instanceof Refused ? error.refusal : 'unreachable' };
    }
  };
}

/** The rules of a site's robots.txt; one that is missing, fails or takes too long has none. */
async function rulesOf(
  origin: string,
  deps: IEgressDeps,
  signal: AbortSignal,
  allow?: (target: URL) => boolean,
): Promise<ISiteRule[]> {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(RULES_MS)]);
  const read = async (answer: Response) => {
    const { bytes, more } = await bodyOf(answer, RULES_BYTES);
    const text = new TextDecoder().decode(bytes);
    // Half a line says something else than the whole one.
    const whole = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1;
    return rulesFor(more ? text.slice(0, whole) : text, READER);
  };
  return ask(new URL('/robots.txt', origin), deps, bounded, read, async (target) => {
    if (allow && !allow(target)) throw new Refused('not-allowed');
  }).catch((error) => {
    if (allow && error instanceof Refused && error.refusal === 'not-allowed') throw error;
    return [];
  });
}

/** One GET, followed where it leads while each address may be asked, and what `take` makes of its answer. */
async function ask<T>(
  from: URL,
  deps: IEgressDeps,
  signal: AbortSignal,
  take: (answer: Response, at: URL) => Promise<T>,
  admit?: (url: URL) => Promise<void>,
  accept = HEADERS.accept,
): Promise<T> {
  let next = from;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    // Judged on every hop, and asked over https whatever it says.
    const url = pageAddress(next.href);
    if (!url || url.href.length > MAX_ADDRESS_CHARS) throw new Refused('not-allowed');
    await admit?.(url);
    const exchange = await openEgressExchange(
      url,
      { headers: { ...HEADERS, accept } },
      {},
      deps,
      signal,
    );
    if (!('response' in exchange))
      throw new Refused(exchange.reason === 'unresolvable' ? 'unreachable' : 'not-allowed');
    try {
      const { response } = exchange;
      if (response.ok) return await take(response, url);
      const location = REDIRECTS.has(response.status) ? response.headers.get('location') : null;
      if (!location) break;
      next = new URL(location, url);
    } finally {
      await exchange.close();
    }
  }
  throw new Refused('unreachable');
}

async function pageBody(answer: Response, purpose: 'render' | 'read') {
  const stated = answer.headers.get('content-type') ?? '';
  const type = stated.split(';')[0]?.trim().toLowerCase() ?? '';
  if (purpose === 'render' ? type !== 'text/html' : !TYPES.includes(type))
    throw new Refused('not-text');
  const limit = purpose === 'render' ? BROWSER_HTML_BYTES : PAGE_BYTES;
  if (Number(answer.headers.get('content-length')) > limit) throw new Refused('too-large');
  const { bytes, more } = await bodyOf(answer, limit);
  if (more) throw new Refused('too-large');
  return { type, bytes, stated };
}

export async function browserHtml(answer: Response): Promise<string> {
  const { bytes, stated } = await pageBody(answer, 'render');
  return decoded(bytes, stated, charsetIn(bytes));
}

async function pageOf(answer: Response, at: URL, maxChars: number): Promise<IWebPage> {
  const { type, bytes, stated } = await pageBody(answer, 'read');
  const { title, text, truncated } =
    type === 'text/html'
      ? extractHtml(decoded(bytes, stated, charsetIn(bytes)), maxChars)
      : extractPlain(decoded(bytes, stated), type === 'text/markdown');
  if (text === '') throw new Refused('empty');
  return {
    url: at.href,
    title,
    text: cut(text, maxChars),
    cut: truncated === true || text.length > maxChars,
  };
}

const CHARSET = /charset\s*=[\s"']*([\w:.-]+)/iu;

/** Old Korean pages often name their charset only here, in the page itself. */
function charsetIn(bytes: Uint8Array): string {
  const start = new TextDecoder('latin1').decode(bytes.subarray(0, CHARSET_BYTES));
  return /<meta\s[^>]*charset[^>]*/iu.exec(start)?.[0] ?? '';
}

/** Text by the first charset named that is one there is, and by UTF-8 when none is. */
function decoded(bytes: Uint8Array, ...namedIn: string[]): string {
  for (const label of namedIn.map((words) => CHARSET.exec(words)?.[1] ?? '')) {
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {
      // Not a name of a charset; the next one may be.
    }
  }
  return new TextDecoder().decode(bytes);
}
