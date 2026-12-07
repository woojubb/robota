/**
 * The shop's own server. The page calls only this Worker; the Worker holds the platform key, defines the
 * agent, serves the shop's MCP server to the platform at `/mcp`, and runs the agent's order tools when
 * the platform asks. Static files in `public/` are served by the assets layer before this runs.
 */
import {
  CAPABILITY,
  RUN_ID_PATTERN,
  MAX_MESSAGE_CHARS,
  agentRequest,
  parseChat,
  reply,
  serveToolCalls,
  type IToolDeps,
} from './agent.js';
import { serveMcp } from './mcp.js';
import {
  accessTokenScopes,
  authorizationServerMetadata,
  authorize,
  challenge,
  insufficientScope,
  kvOnce,
  memoryOnce,
  protectedResourceMetadata,
  register,
  token,
  type IOAuthDeps,
} from './oauth.js';
import { createPlatform, PlatformError, type IPlatform } from './platform.js';
import { sampleCustomers, type IReturn, type IReturnStore } from './shop.js';

export interface IEnv {
  ASSETS: Fetcher;
  /** The platform's API origin, such as `https://api.robota.io`. */
  PLATFORM_URL: string;
  /** A project API key: a Worker secret, never sent to the browser. */
  PLATFORM_KEY: string;
  /** Where created returns are kept. */
  RETURNS?: KVNamespace;
  /**
   * The token the platform presents to this site's MCP server: a Worker secret, and the header of the
   * project's `catalog` connection.
   */
  MCP_TOKEN: string;
  /** Signs the shop's OAuth client ids, codes and tokens; without it the MCP server takes only `MCP_TOKEN`. */
  OAUTH_SECRET?: string;
  /**
   * The secret issued with the client id `REGISTERED_CLIENT_ID`, for a platform that signs in as a
   * client with a secret; without it that client is not offered.
   */
  REGISTERED_CLIENT_SECRET?: string;
  /** Where that client may be sent back to, comma-separated. */
  REGISTERED_CLIENT_REDIRECTS?: string;
  /** Per-visitor message rate at the edge; the project's own limits stay the hard cost cap. */
  CHAT_LIMITER?: RateLimit;
}

/** The client id this shop issued with a secret, for the platform's confidential sign-in. */
export const REGISTERED_CLIENT_ID = 'robota-platform';

/** The longest the platform holds a run read open; the page asks for shorter waits to show each step. */
const MAX_WAIT_SECONDS = 20;
const MAX_BODY_CHARS = 16 * 1024;

export interface IAppDeps extends IToolDeps {
  limiter?: RateLimit;
  log?: (message: string, detail: Record<string, unknown>) => void;
}

type TErrorCode =
  | 'invalid'
  | 'forbidden'
  | 'rate_limited'
  | 'busy'
  | 'quota'
  | 'paused'
  | 'unavailable'
  | 'not_found'
  | 'conflict'
  | 'upstream';

const STATUS: Record<TErrorCode, number> = {
  invalid: 400,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  busy: 429,
  quota: 429,
  paused: 503,
  unavailable: 503,
  upstream: 502,
};

const SUGGESTIONS = [
  'Do you have the classic mug in blue? How many are left?',
  'I am mina@example.com. Where is my order 1042?',
  'Order 1013, alex@example.com: one of the bowls arrived chipped. Can I return it?',
  'Is the bud vase dishwasher safe, and when is it back in stock?',
];

export function createApp(deps: IAppDeps): (request: Request) => Promise<Response> {
  const log = deps.log ?? ((message, detail) => console.error(message, JSON.stringify(detail)));

  return async (request) => {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (request.method === 'GET' && path === '/api/config') {
        return json({
          samples: sampleCustomers(deps.now()),
          suggestions: SUGGESTIONS,
          maxChars: MAX_MESSAGE_CHARS,
        });
      }
      if (request.method === 'GET' && path === '/api/usage')
        return json(await usage(deps.platform));
      if (request.method === 'POST' && path === '/api/chat') return await chat(request);

      const match = /^\/api\/runs\/([^/]+)(\/approve|\/cancel)?$/.exec(path);
      if (match) {
        const id = decodeSegment(match[1] ?? '');
        if (id === undefined || !RUN_ID_PATTERN.test(id)) return fail('not_found', 'No such run.');
        const sub = match[2];
        if (request.method === 'GET' && !sub) {
          const run = await deps.platform.getRun(id, clampWait(url.searchParams.get('wait')));
          // Reading tools run as soon as the agent asks; the page sees the run already moving again.
          return json(reply(await serveToolCalls(run, deps), deps.now()));
        }
        if (request.method === 'POST' && sub) {
          if (!sameOrigin(request)) return fail('forbidden', 'Cross-site requests are refused.');
          if (sub === '/cancel') return json(reply(await deps.platform.cancelRun(id), deps.now()));
          const body = await readJson(request);
          const actionId = (body as { actionId?: unknown } | undefined)?.actionId;
          const approve = (body as { approve?: unknown } | undefined)?.approve;
          if (typeof actionId !== 'string' || typeof approve !== 'boolean')
            return fail('invalid', 'Send { actionId, approve }.');
          const run = await deps.platform.getRun(id, 0);
          if (run.status !== 'requires_action' || run.action?.id !== actionId)
            return fail('conflict', 'This is no longer waiting for your approval.');
          return json(reply(await serveToolCalls(run, deps, { actionId, approve }), deps.now()));
        }
      }
      return fail('not_found', 'Not found.');
    } catch (error) {
      return await translate(error, path);
    }
  };

  async function chat(request: Request): Promise<Response> {
    if (!sameOrigin(request)) return fail('forbidden', 'Cross-site requests are refused.');
    if (deps.limiter) {
      // There is no visitor account to key on, so the address is the best available key; the limit is
      // generous enough for people sharing one address.
      const visitor = request.headers.get('cf-connecting-ip') ?? 'unknown';
      const { success } = await deps.limiter.limit({ key: visitor });
      if (!success)
        return fail(
          'rate_limited',
          'Too many messages from your network. Wait a minute and try again.',
        );
    }
    const parsed = parseChat(await readJson(request));
    if (!parsed.ok) return fail('invalid', parsed.message);
    const { id, message, previousRunId } = parsed.value;
    const run = await deps.platform.putRun(id, {
      capability: CAPABILITY,
      request: agentRequest(message, deps.now()),
      ...(previousRunId ? { previousRunId } : {}),
    });
    return json(reply(run, deps.now()), run.status === 'queued' ? 202 : 200);
  }

  /** Turns a platform refusal into something a visitor can act on, and logs what they should not see. */
  async function translate(error: unknown, path: string): Promise<Response> {
    if (!(error instanceof PlatformError)) {
      log('unexpected error', { path, error: String(error) });
      return fail('upstream', 'Something went wrong on our side. Try again.');
    }
    switch (error.code) {
      case 'invalid_request':
        return error.message.startsWith('previousRunId')
          ? fail('conflict', 'This conversation cannot be continued. Start a new one.')
          : fail('invalid', error.message);
      case 'not_found':
        return fail('not_found', 'That conversation turn no longer exists.');
      case 'run_conflict':
        return fail('conflict', 'That message id was already used. Send it again.');
      case 'project_suspended':
        return fail('paused', 'The demo is paused by its operator right now.');
      case 'capability_unavailable':
        return fail('unavailable', 'The assistant is unavailable right now. Try again shortly.');
      case 'quota_exceeded':
        // The platform says the same for "too many active runs" and "daily limit reached"; the usage
        // tells which one the visitor is facing.
        return (await dailyLimitReached())
          ? fail('quota', 'Today’s shared demo quota is used up. It resets at 00:00 UTC.')
          : fail('busy', 'The assistant is busy with other visitors. Try again in a few seconds.');
      default:
        log('platform refusal', {
          path,
          code: error.code,
          status: error.status,
          message: error.message,
        });
        return fail('upstream', 'The platform could not take the request. Try again.');
    }
  }

  async function dailyLimitReached(): Promise<boolean> {
    try {
      const current = await usage(deps.platform);
      return current.used >= current.limit;
    } catch {
      return false;
    }
  }
}

async function usage(platform: IPlatform) {
  const view = await platform.usage();
  const today = view.capabilities[CAPABILITY];
  return {
    day: view.day,
    used: today?.units ?? 0,
    runs: today?.runs ?? 0,
    limit: view.dailyUnitLimit,
  };
}

/** Writes must come from this site's own page: browsers send `Sec-Fetch-Site`, older ones `Origin`. */
function sameOrigin(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site) return site === 'same-origin';
  return request.headers.get('origin') === new URL(request.url).origin;
}

function decodeSegment(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

function clampWait(raw: string | null): number {
  const value = Number(raw ?? 0);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.floor(value), MAX_WAIT_SECONDS);
}

async function readJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text.length > MAX_BODY_CHARS) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function fail(code: TErrorCode, message: string): Response {
  return json({ error: { code, message } }, STATUS[code]);
}

/** Returns in Workers KV: one key per order and item, so an item is returned at most once. */
export function kvReturns(kv: KVNamespace): IReturnStore {
  const key = (orderNumber: string, sku: string) => `return:${orderNumber}:${sku}`;
  return {
    get: async (orderNumber, sku) =>
      (await kv.get<IReturn>(key(orderNumber, sku), 'json')) ?? undefined,
    put: (entry) => kv.put(key(entry.orderNumber, entry.sku), JSON.stringify(entry)),
  };
}

/** Returns kept for the life of one isolate: for local runs without a KV binding. */
export function memoryReturns(): IReturnStore {
  const entries = new Map<string, IReturn>();
  return {
    get: async (orderNumber, sku) => entries.get(`${orderNumber}:${sku}`),
    put: async (entry) => void entries.set(`${entry.orderNumber}:${entry.sku}`, entry),
  };
}

const fallbackReturns = memoryReturns();
const fallbackOnce = memoryOnce();

/** The authorization server and the MCP endpoint's sign-in, when the site has an OAuth secret. */
export function serveOAuth(request: Request, deps: IOAuthDeps): Promise<Response> | undefined {
  const { pathname } = new URL(request.url);
  const json = (body: unknown) =>
    Response.json(body, { headers: { 'cache-control': 'public, max-age=300' } });
  if (
    pathname === '/.well-known/oauth-protected-resource' ||
    pathname === '/.well-known/oauth-protected-resource/mcp'
  )
    return Promise.resolve(json(protectedResourceMetadata(deps.origin)));
  if (pathname === '/.well-known/oauth-authorization-server')
    return Promise.resolve(json(authorizationServerMetadata(deps.origin)));
  if (pathname === '/oauth/register' && request.method === 'POST') return register(deps, request);
  if (pathname === '/oauth/authorize') return authorize(deps, request);
  if (pathname === '/oauth/token') return token(deps, request);
  return undefined;
}

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  return [...bytes]
    .map((byte) => byte.toString(36).padStart(2, '0'))
    .join('')
    .toUpperCase()
    .slice(0, 8);
}

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    const returns = env.RETURNS ? kvReturns(env.RETURNS) : fallbackReturns;
    const oauth: IOAuthDeps | undefined = env.OAUTH_SECRET
      ? {
          secret: env.OAUTH_SECRET,
          origin: url.origin,
          once: env.RETURNS ? kvOnce(env.RETURNS) : fallbackOnce,
          fetch: (input, init) => fetch(input, init),
          now: () => new Date(),
          ...(env.REGISTERED_CLIENT_SECRET
            ? {
                registered: {
                  id: REGISTERED_CLIENT_ID,
                  secret: env.REGISTERED_CLIENT_SECRET,
                  name: 'Robota Platform (registered client)',
                  redirectUris: (env.REGISTERED_CLIENT_REDIRECTS ?? '')
                    .split(',')
                    .map((uri) => uri.trim())
                    .filter(Boolean),
                },
              }
            : {}),
        }
      : undefined;
    if (oauth) {
      const answered = serveOAuth(request, oauth);
      if (answered) return answered;
    }
    if (url.pathname === '/mcp')
      return serveMcp(request, {
        token: env.MCP_TOKEN,
        today: new Date(),
        returns,
        ...(oauth
          ? {
              accessTokenScopes: (value: string) => accessTokenScopes(oauth, value),
              challenge: challenge(oauth.origin),
              insufficientScope: (needed: readonly string[]) =>
                insufficientScope(oauth.origin, needed),
            }
          : {}),
      });
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (!env.PLATFORM_KEY) return fail('unavailable', 'The site is not configured yet.');
    return createApp({
      platform: createPlatform({ baseUrl: env.PLATFORM_URL, key: env.PLATFORM_KEY }),
      returns,
      now: () => new Date(),
      newId,
      ...(env.CHAT_LIMITER ? { limiter: env.CHAT_LIMITER } : {}),
    })(request);
  },
} satisfies ExportedHandler<IEnv>;
