/**
 * The frame a service's HTTP API stands in: routes tried in order, writes taken only from the service's own
 * pages, bounded JSON bodies, and refusals as `{ error: { code, message } }`. The codes are the service's;
 * those the frame itself refuses with are `TFrameCode`.
 */
import { isInsecure } from './https.js';
import { networkOf } from './network.js';

export type TFrameCode = 'invalid' | 'forbidden' | 'not_found' | 'rate_limited' | 'unavailable';

export interface ILimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface IRouteContext {
  request: Request;
  url: URL;
  /** The groups of the route's path, decoded. */
  params: string[];
}
export type THandler = (context: IRouteContext) => Promise<Response>;

/** Why a write is taken although it does not come from the service's own pages; any other has to. */
export interface IRouteRules {
  /** The handler checks a bearer token, which another site cannot make a browser send. */
  bearer?: true;
  /**
   * A token in the path is the whole authority, as in the one-click link of a mail, which the servers of a
   * mail company post to. The body is theirs, not the service's: the handler gets the request without it.
   */
  pathToken?: true;
}
export type TRoute = [method: string, path: RegExp, handler: THandler, rules?: IRouteRules];

/** Ends a request with one of the service's codes, from however deep. */
export class Refusal extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
  });
}

/** What went wrong as a word that is safe to log: the error's code, never its message. */
export function errorKind(error: unknown): string {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code.slice(0, 40) : 'error';
}

/** The network to count a request by. */
export const senderOf = (request: Request): string =>
  networkOf(request.headers.get('cf-connecting-ip') ?? 'unknown');

/** Writes must come from this site's own pages: browsers send `Sec-Fetch-Site`, older ones `Origin`. */
function sameOrigin(request: Request, url: URL): boolean {
  // A page over plain http is not this site's: nothing it sends is taken.
  if (isInsecure(url)) return false;
  const site = request.headers.get('sec-fetch-site');
  if (site) return site === 'same-origin';
  return request.headers.get('origin') === url.origin;
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return '';
  }
}

export interface IHttpFrame<TCode extends string> {
  refuse: (code: TCode) => never;
  failure(code: TCode): Response;
  readBody(request: Request): Promise<Record<string, unknown>>;
  limited(limiter: ILimiter | undefined, key: string): Promise<void>;
  serve(routes: readonly TRoute[]): (request: Request) => Promise<Response>;
}

export function createHttpFrame<TCode extends string>(options: {
  status: Readonly<Record<TCode | TFrameCode, number>>;
  maxBodyBytes: number;
  log(event: string, detail: Record<string, unknown>): void;
  /** The code of an error that has an answer of its own; any other is logged and `unavailable`. */
  codeOf?: (error: unknown) => TCode | TFrameCode | undefined;
}): IHttpFrame<TCode | TFrameCode> {
  type TAny = TCode | TFrameCode;
  const refuse = (code: TAny): never => {
    throw new Refusal(code);
  };
  const failure = (code: TAny): Response =>
    json({ error: { code, message: code.replace(/_/gu, ' ') } }, options.status[code]);

  async function readBody(request: Request): Promise<Record<string, unknown>> {
    if (!/^application\/json\s*(;|$)/iu.test(request.headers.get('content-type') ?? ''))
      return refuse('invalid');
    const length = Number(request.headers.get('content-length') ?? 0);
    if (length > options.maxBodyBytes) return refuse('invalid');
    const text = await request.text();
    if (text.length > options.maxBodyBytes) return refuse('invalid');
    if (text.trim() === '') return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return refuse('invalid');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      return refuse('invalid');
    return parsed as Record<string, unknown>;
  }

  async function limited(limiter: ILimiter | undefined, key: string): Promise<void> {
    if (!limiter) return;
    const { success } = await limiter.limit({ key });
    if (!success) refuse('rate_limited');
  }

  async function answer(routes: readonly TRoute[], request: Request): Promise<Response> {
    const url = new URL(request.url);
    for (const [method, path, handler, rules] of routes) {
      if (request.method !== method) continue;
      const match = path.exec(url.pathname);
      if (!match) continue;
      const params = match.slice(1).map(decoded);
      if (rules?.pathToken) {
        const { headers } = request;
        return handler({ request: new Request(url, { method, headers }), url, params });
      }
      if (method !== 'GET' && !rules?.bearer && !sameOrigin(request, url))
        return refuse('forbidden');
      return handler({ request, url, params });
    }
    return failure('not_found');
  }

  return {
    refuse,
    failure,
    readBody,
    limited,
    serve: (routes) => async (request) => {
      try {
        return await answer(routes, request);
      } catch (error) {
        // Only this frame's `refuse` makes one, so its code is one of the service's.
        if (error instanceof Refusal) return failure(error.code as TAny);
        const code = options.codeOf?.(error);
        if (code) return failure(code);
        options.log('unexpected error', {
          kind: errorKind(error),
          name: (error as Error | undefined)?.name ?? '',
        });
        return failure('unavailable');
      }
    },
  };
}
