/**
 * The site's own server. The page calls only this Worker; the Worker holds the project key and is the one
 * caller of the Robota platform. Static files in `public/` are served by the assets layer before this runs.
 */
import { createPlatform, PlatformError, type IPlatform, type IPlatformRun } from './platform.js';
import { CAPABILITY, MAX_TEXT_CHARS, RUN_ID_PATTERN, parseRunInput, publicTasks } from './tasks.js';

export interface IEnv {
  ASSETS: Fetcher;
  /** The platform's API origin, such as `https://api.robota.io`. */
  PLATFORM_URL: string;
  /** A project API key: a Worker secret, never sent to the browser. */
  PLATFORM_KEY: string;
  /** Per-visitor submit rate at the edge; the project's own limits stay the hard cost cap. */
  SUBMIT_LIMITER?: RateLimit;
}

/** The longest the platform holds a run read open; the page asks for shorter waits to show progress. */
const MAX_WAIT_SECONDS = 20;
/** A submit is the text plus a few short fields; anything far larger is not from the page. */
const MAX_BODY_CHARS = 64 * 1024;

export interface IAppDeps {
  platform: IPlatform;
  limiter?: RateLimit;
  log?: (message: string, detail: Record<string, unknown>) => void;
}

/** What the page receives about a run: the output and what it cost, never the instructions. */
interface IRunReply {
  id: string;
  status: IPlatformRun['status'];
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  output?: string;
  tokens?: number;
  error?: { code: string; message: string };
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

export function createApp(deps: IAppDeps): (request: Request) => Promise<Response> {
  const log = deps.log ?? ((message, detail) => console.error(message, JSON.stringify(detail)));

  return async (request) => {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (request.method === 'GET' && path === '/api/config') {
        return json({ tasks: publicTasks(), maxChars: MAX_TEXT_CHARS });
      }
      if (request.method === 'GET' && path === '/api/usage')
        return json(await usage(deps.platform));
      if (request.method === 'POST' && path === '/api/runs') return await submit(request);

      const match = /^\/api\/runs\/([^/]+)(\/cancel)?$/.exec(path);
      if (match) {
        const id = decodeSegment(match[1] ?? '');
        if (id === undefined || !RUN_ID_PATTERN.test(id)) return fail('not_found', 'No such run.');
        if (request.method === 'GET' && !match[2]) {
          const wait = clampWait(url.searchParams.get('wait'));
          return json(reply(await deps.platform.getRun(id, wait)));
        }
        if (request.method === 'POST' && match[2]) {
          if (!sameOrigin(request)) return fail('forbidden', 'Cross-site requests are refused.');
          return json(reply(await deps.platform.cancelRun(id)));
        }
      }
      return fail('not_found', 'Not found.');
    } catch (error) {
      return await translate(error, path);
    }
  };

  async function submit(request: Request): Promise<Response> {
    if (!sameOrigin(request)) return fail('forbidden', 'Cross-site requests are refused.');
    if (deps.limiter) {
      // There is no visitor account to key on, so the address is the best available key; the limit is
      // generous enough for people sharing one address.
      const visitor = request.headers.get('cf-connecting-ip') ?? 'unknown';
      const { success } = await deps.limiter.limit({ key: visitor });
      if (!success)
        return fail(
          'rate_limited',
          'Too many requests from your network. Wait a minute and try again.',
        );
    }
    const body = await readJson(request);
    if (body === TOO_LARGE) return fail('invalid', 'The request is too large.');
    const parsed = parseRunInput(body);
    if (!parsed.ok) return fail('invalid', parsed.message);
    const run = await deps.platform.putRun(parsed.value.id, {
      capability: CAPABILITY,
      request: parsed.value.request,
    });
    return json(reply(run), run.status === 'queued' ? 202 : 200);
  }

  /** Turns a platform refusal into something a visitor can act on, and logs what they should not see. */
  async function translate(error: unknown, path: string): Promise<Response> {
    if (!(error instanceof PlatformError)) {
      log('unexpected error', { path, error: String(error) });
      return fail('upstream', 'Something went wrong on our side. Try again.');
    }
    switch (error.code) {
      case 'invalid_request':
        return fail('invalid', error.message);
      case 'not_found':
        return fail('not_found', 'That run no longer exists.');
      case 'run_conflict':
        return fail('conflict', 'That run id was already used for different text. Submit again.');
      case 'project_suspended':
        return fail('paused', 'The demo is paused by its operator right now.');
      case 'capability_unavailable':
        return fail(
          'unavailable',
          'The writing model is unavailable right now. Try again shortly.',
        );
      case 'quota_exceeded':
        // The platform says the same for "too many active runs" and "daily limit reached"; the usage
        // tells which one the visitor is facing.
        return (await dailyLimitReached())
          ? fail('quota', 'Today’s shared demo quota is used up. It resets at 00:00 UTC.')
          : fail('busy', 'The demo is busy with other visitors. Try again in a few seconds.');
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

function reply(run: IPlatformRun): IRunReply {
  const output = run.result?.output;
  return {
    id: run.id,
    status: run.status,
    createdAt: run.createdAt,
    ...(run.startedAt ? { startedAt: run.startedAt } : {}),
    ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
    ...(typeof output === 'string' ? { output } : {}),
    ...(run.usage?.status === 'reported' ? { tokens: run.usage.units } : {}),
    ...(run.error ? { error: runError(run.error.code) } : {}),
  };
}

function runError(code: string): { code: string; message: string } {
  if (code === 'unavailable')
    return { code, message: 'The writing model could not run this time. Try again.' };
  if (code === 'interrupted')
    return { code, message: 'The run was interrupted before it finished. Try again.' };
  return {
    code: 'failed',
    message: 'The model did not finish this one. Try again, or shorten the text.',
  };
}

/** Writes must come from this site's own page: browsers send `Sec-Fetch-Site`, older ones `Origin`. */
function sameOrigin(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site) return site === 'same-origin';
  const origin = request.headers.get('origin');
  return origin === new URL(request.url).origin;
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

const TOO_LARGE = Symbol('too large');
async function readJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text.length > MAX_BODY_CHARS) return TOO_LARGE;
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

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (!env.PLATFORM_KEY) return fail('unavailable', 'The site is not configured yet.');
    return createApp({
      platform: createPlatform({ baseUrl: env.PLATFORM_URL, key: env.PLATFORM_KEY }),
      ...(env.SUBMIT_LIMITER ? { limiter: env.SUBMIT_LIMITER } : {}),
    })(request);
  },
} satisfies ExportedHandler<IEnv>;
